import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, optionalAuth } from '../../middleware/auth.middleware';
import {
  requireAdmin,
  requireAnyPermission,
  requireSuperAdmin,
} from '../../middleware/rbac.middleware';
import { AppError } from '../../middleware/error.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { emergencyOperationsService } from './emergency-operations.service';
import {
  CRITICAL_EMERGENCY_MODULES,
  EmergencyModuleKey,
  isValidEmergencyModuleKey,
} from './emergency-operations.types';

export const emergencyPublicRoutes = Router();
export const emergencyAdminRoutes = Router();

// ==========================================
// PUBLIC CLIENT STATUS & EVALUATION ENDPOINTS
// ==========================================

/**
 * GET /api/v1/emergency/status
 * Lightweight public endpoint returning active emergency mode, suspended modules,
 * regional restrictions, localized messages, and configVersion.
 */
emergencyPublicRoutes.get(
  '/status',
  optionalAuth,
  async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const snapshot = await emergencyOperationsService.getResolvedSnapshot();
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      ResponseUtil.success(res, snapshot, 'تم استرجاع حالة عمليات الطوارئ بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/emergency/evaluate
 * Evaluates whether a specific module (+ optional regional context) is currently operational.
 */
emergencyPublicRoutes.post(
  '/evaluate',
  optionalAuth,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { moduleKey, geo } = req.body || {};
      if (!moduleKey || !isValidEmergencyModuleKey(String(moduleKey))) {
        throw new AppError('معرف الوحدة غير صالح.', 400, 'INVALID_MODULE_KEY');
      }
      const result = await emergencyOperationsService.evaluateAccess(
        String(moduleKey) as EmergencyModuleKey,
        geo
      );
      ResponseUtil.success(res, result);
    } catch (error) {
      next(error);
    }
  }
);

// ==========================================
// ADMIN EMERGENCY OPERATIONS CONTROL CENTER
// ==========================================

emergencyAdminRoutes.use(authenticate, requireAdmin);

const buildActor = (req: Request) => ({
  id: req.user!.userId,
  email: req.user!.email,
  role: req.user!.role,
});

/**
 * GET /api/v1/admin/emergency-operations
 * Returns full emergency dashboard state (global mode, 15 modules, regional rules, schedules, geo hierarchy, audit logs).
 */
emergencyAdminRoutes.get(
  '/',
  requireAnyPermission('emergency:view', 'emergency:manage', 'emergency:mode_control', 'emergency:restore'),
  async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const state = await emergencyOperationsService.getAdminDashboardState();
      ResponseUtil.success(res, state, 'تم استرجاع بيانات مركز عمليات الطوارئ بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/admin/emergency-operations/audit-logs
 * Read-only immutable audit history.
 */
emergencyAdminRoutes.get(
  '/audit-logs',
  requireAnyPermission('emergency:view', 'emergency:manage', 'emergency:mode_control', 'audit:view'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const page = parseInt(String(req.query.page || '1'), 10) || 1;
      const limit = parseInt(String(req.query.limit || '50'), 10) || 50;
      const targetType = req.query.targetType ? String(req.query.targetType) : undefined;
      const targetKey = req.query.targetKey ? String(req.query.targetKey) : undefined;
      const action = req.query.action ? String(req.query.action) : undefined;

      const data = await emergencyOperationsService.getAuditLogs({
        page,
        limit,
        targetType,
        targetKey,
        action,
      });
      ResponseUtil.success(res, data);
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PUT /api/v1/admin/emergency-operations/mode
 * Strictly requires SUPER_ADMIN role + mandatory reason + critical confirmation.
 * Allows selecting exact affected modules without auto-disabling unrelated modules.
 */
emergencyAdminRoutes.put(
  '/mode',
  requireSuperAdmin,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const updated = await emergencyOperationsService.updateEmergencyMode(
        req.body || {},
        buildActor(req),
        req
      );
      ResponseUtil.success(res, updated, 'تم تحديث وضع عمليات الطوارئ بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PUT /api/v1/admin/emergency-operations/modules/:moduleKey
 * Update module status, bilingual messages, display mode, expected restoration, and schedule.
 * Suspending critical modules additionally requires SUPER_ADMIN or emergency:mode_control.
 */
emergencyAdminRoutes.put(
  '/modules/:moduleKey',
  requireAnyPermission('emergency:manage', 'emergency:mode_control', 'emergency:restore'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const moduleKey = String(req.params.moduleKey);
      const body = req.body || {};

      if (
        isValidEmergencyModuleKey(moduleKey) &&
        CRITICAL_EMERGENCY_MODULES.has(moduleKey) &&
        body.status &&
        body.status !== 'ENABLED'
      ) {
        const { AdminRbacService } = await import('../admin/admin-rbac.service');
        const perms = await AdminRbacService.getUserPermissions(req.user!.userId);
        const roles = await AdminRbacService.getUserRoleNames(req.user!.userId);
        if (!roles.includes('SUPER_ADMIN') && !perms.has('emergency:mode_control')) {
          throw new AppError(
            'تتطلب قيود الوحدات الحرجة صلاحية Super Admin أو emergency:mode_control.',
            403,
            'FORBIDDEN_CRITICAL_EMERGENCY_CONTROL'
          );
        }
      }

      const updated = await emergencyOperationsService.updateModuleControl(
        moduleKey,
        body,
        buildActor(req),
        req
      );
      ResponseUtil.success(res, updated, 'تم تحديث إعدادات الوحدة في مركز الطوارئ بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/admin/emergency-operations/modules/:moduleKey/restore
 * Immediate manual restoration of a module with mandatory reason.
 */
emergencyAdminRoutes.post(
  '/modules/:moduleKey/restore',
  requireAnyPermission('emergency:restore', 'emergency:manage', 'emergency:mode_control'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const moduleKey = String(req.params.moduleKey);
      const { reason, expectedVersion } = req.body || {};
      const updated = await emergencyOperationsService.updateModuleControl(
        moduleKey,
        {
          status: 'ENABLED',
          reason,
          expectedVersion,
        },
        buildActor(req),
        req
      );
      ResponseUtil.success(res, updated, 'تمت استعادة عمل الوحدة بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/admin/emergency-operations/regional-restrictions
 * Create regional restriction by Country, Governorate, City, or Delivery Area.
 */
emergencyAdminRoutes.post(
  '/regional-restrictions',
  requireAnyPermission('emergency:manage', 'emergency:mode_control'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const created = await emergencyOperationsService.createRegionalRestriction(
        req.body || {},
        buildActor(req),
        req
      );
      ResponseUtil.created(res, created, 'تم تطبيق التقييد الإقليمي بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/admin/emergency-operations/regional-restrictions/:id/restore
 * Lift a regional restriction manually with mandatory reason.
 */
emergencyAdminRoutes.post(
  '/regional-restrictions/:id/restore',
  requireAnyPermission('emergency:restore', 'emergency:manage', 'emergency:mode_control'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const { reason } = req.body || {};
      const updated = await emergencyOperationsService.restoreRegionalRestriction(
        id,
        reason,
        buildActor(req),
        req
      );
      ResponseUtil.success(res, updated, 'تم رفع التقييد الإقليمي واستعادة الخدمة بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/admin/emergency-operations/schedules
 * Schedule future suspension or automatic restoration.
 */
emergencyAdminRoutes.post(
  '/schedules',
  requireAnyPermission('emergency:manage', 'emergency:mode_control'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const schedule = await emergencyOperationsService.createSchedule(
        req.body || {},
        buildActor(req),
        req
      );
      ResponseUtil.created(res, schedule, 'تم إنشاء جدولة الطوارئ بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/admin/emergency-operations/schedules/:id/cancel
 * Cancel a pending emergency schedule.
 */
emergencyAdminRoutes.post(
  '/schedules/:id/cancel',
  requireAnyPermission('emergency:manage', 'emergency:mode_control'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const { reason } = req.body || {};
      const updated = await emergencyOperationsService.cancelSchedule(
        id,
        reason,
        buildActor(req),
        req
      );
      ResponseUtil.success(res, updated, 'تم إلغاء الجدولة بنجاح.');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/admin/emergency-operations/reconcile
 * Trigger due schedule reconciliation on demand (Super Admin only).
 */
emergencyAdminRoutes.post(
  '/reconcile',
  requireSuperAdmin,
  async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await emergencyOperationsService.reconcileSchedules(new Date());
      ResponseUtil.success(res, result, 'تمت مطابقة وتنفيذ الجدولات المستحقة.');
    } catch (error) {
      next(error);
    }
  }
);

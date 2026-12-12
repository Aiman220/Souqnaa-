import { SocketService } from '../../services/websocket/socket.service';
import express, { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { authenticate } from '../../middleware/auth.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { notificationPreferenceService } from './services/notification-preference.service';
import { notificationTokenService } from './services/notification-token.service';
import { notificationTemplateService } from './services/notification-template.service';
import { notificationAnalyticsService } from './services/notification-analytics.service';
import { notificationDispatcher } from './services/notification-dispatcher';
import { NotificationEventFactory } from './events/domain-events';
import { NotificationCategory, NotificationPriority, NotificationChannel, AppType, normalizePriority } from './notification.types';
import { adminNotificationRouter } from './services/admin-notification-router.service';
import {
  ADMIN_WORKFLOW_MODULES,
  summarizeAdminWorkflowNotifications,
} from './services/admin-workflow-notification.service';
import { smtpEmailProvider } from './providers/email.provider';
import { emailTrackingService } from './services/email-tracking.service';
import { smsNotificationProvider } from './providers/sms.provider';
import { smsTrackingService } from './services/sms-tracking.service';
import { EmailTemplateKey } from './templates/email-templates';
import { adminEmailRoutes } from './admin-email.routes';
import { adminSmsRoutes } from './admin-sms.routes';

const router = Router();

// ═══════════════════════════════════════════════════════════════════════════════
// EMAIL PROVIDER WEBHOOKS (Unauthenticated — protected by Svix / SNS signatures)
// Mounted BEFORE router.use(authenticate)
// ═══════════════════════════════════════════════════════════════════════════════

// POST /api/v1/notifications/webhooks/resend — Resend delivery, bounce, complaint events
router.post('/webhooks/resend', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawBody = (req as any).rawBody || JSON.stringify(req.body || {});
    const result = await emailTrackingService.processResendWebhook({
      rawBody,
      headers: req.headers,
      payload: req.body,
    });

    if (!result.accepted) {
      const statusCode = result.eventType === 'SIGNATURE_INVALID' ? 401 : 400;
      return res.status(statusCode).json({ success: false, ...result });
    }

    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/webhooks/ses — Amazon SES SNS bounce, complaint, delivery, reject
router.post(
  '/webhooks/ses',
  express.text({ type: 'text/plain', limit: '1mb' }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawBody = (req as any).rawBody || (typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
      let parsedPayload: any = typeof req.body === 'object' ? req.body : undefined;
      if (!parsedPayload && typeof req.body === 'string') {
        try {
          parsedPayload = JSON.parse(req.body);
        } catch (_) {}
      }

      const result = await emailTrackingService.processSesSnsWebhook({
        rawBody,
        headers: req.headers,
        payload: parsedPayload,
      });

      if (!result.accepted) {
        const statusCode = result.eventType === 'SIGNATURE_INVALID' ? 403 : 400;
        return res.status(statusCode).json({ success: false, ...result });
      }

      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      next(error);
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// SMS PROVIDER WEBHOOKS (Unauthenticated — protected by X-Twilio-Signature / HMAC)
// Mounted BEFORE router.use(authenticate)
// ═══════════════════════════════════════════════════════════════════════════════

// POST /api/v1/notifications/webhooks/sms/twilio — Official Twilio StatusCallback DLR webhook
router.post(
  '/webhooks/sms/twilio',
  express.urlencoded({ extended: false }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
      const fullUrl = host ? `${proto}://${host}${req.originalUrl}` : undefined;
      const rawBody = (req as any).rawBody || '';

      const result = await smsTrackingService.processTwilioWebhook({
        url: fullUrl,
        rawBody,
        headers: req.headers,
        bodyParams: req.body && typeof req.body === 'object' ? req.body : undefined,
      });

      if (!result.accepted) {
        const statusCode = result.eventType === 'SIGNATURE_INVALID' ? 403 : 400;
        return res.status(statusCode).json({ success: false, ...result });
      }

      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/webhooks/sms/alawael — Alawael DLR webhook (HMAC validated when configured)
router.post('/webhooks/sms/alawael', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawBody = (req as any).rawBody || JSON.stringify(req.body || {});
    const result = await smsTrackingService.processAlawaelWebhook({
      rawBody,
      headers: req.headers,
      payload: req.body,
    });

    if (!result.accepted) {
      const statusCode = result.eventType === 'SIGNATURE_INVALID' ? 401 : 400;
      return res.status(statusCode).json({ success: false, ...result });
    }

    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.use(authenticate);

async function getAdminWorkflowUnreadCounts(userId: string) {
  const rows = await prisma.notification.findMany({
    where: { userId, recipientType: 'ADMIN', isRead: false },
    select: { data: true },
  });
  return summarizeAdminWorkflowNotifications(rows);
}

// Workflow counters are derived from this administrator's persisted notifications.
router.get('/admin/workflow-unread-counts', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin privileges required');
    const [unreadCount, workflowUnreadCounts] = await Promise.all([
      prisma.notification.count({ where: { userId: req.user!.userId, isRead: false } }),
      getAdminWorkflowUnreadCounts(req.user!.userId),
    ]);
    ResponseUtil.success(res, { unreadCount, workflowUnreadCounts });
  } catch (error) {
    next(error);
  }
});

// Mark only this admin's notifications for the record they just opened.
router.patch('/admin/workflow-notifications/read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin privileges required');
    const module = String(req.body?.module || '');
    const entityId = String(req.body?.entityId || '').trim();
    if (!(ADMIN_WORKFLOW_MODULES as readonly string[]).includes(module) || !entityId || entityId.length > 200) {
      return ResponseUtil.badRequest(res, 'A valid workflow module and record ID are required');
    }
    const userId = req.user!.userId;
    await prisma.notification.updateMany({
      where: {
        userId,
        recipientType: 'ADMIN',
        isRead: false,
        AND: [
          { data: { contains: `"module":"${module}"` } },
          { data: { contains: `"entityId":"${entityId}"` } },
        ],
      },
      data: { isRead: true, readAt: new Date() },
    });
    const [unreadCount, workflowUnreadCounts] = await Promise.all([
      prisma.notification.count({ where: { userId, isRead: false } }),
      getAdminWorkflowUnreadCounts(userId),
    ]);
    SocketService.get()?.emitNotificationBadge(userId, unreadCount);
    SocketService.get()?.emitToUser(userId, 'notification:workflow_read', {
      module,
      entityId,
      unreadCount,
      workflowUnreadCounts,
    });
    ResponseUtil.success(res, { unreadCount, workflowUnreadCounts });
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 1. NOTIFICATION CENTER (CUSTOMER / SELLER / ADMIN)
// ==============================================================================

// GET /api/v1/notifications — Paginated, filterable notifications (cursor & offset supported)
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cursor = (req.query.cursor as string | undefined)?.trim();
    const isExplicitPage = req.query.page !== undefined && !cursor;
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 25));

    const category = req.query.category as string | undefined;
    const priority = req.query.priority as string | undefined;
    const recipientType = req.query.recipientType as string | undefined;
    const unreadOnly = req.query.unread === 'true';

    // Notifications are per recipient, including admin alerts. Never expose another admin's rows.
    const userFilter: any = { userId: req.user!.userId };

    const where: any = { ...userFilter };
    if (recipientType && recipientType !== 'ALL') {
      where.recipientType = recipientType;
    }
    if (category && category !== 'ALL') {
      where.category = category;
    }
    if (unreadOnly) {
      where.isRead = false;
    }
    if (priority && priority !== 'ALL') {
      const norm = normalizePriority(priority);
      if (norm === 'P0') {
        where.priority = { in: ['P0', 'P0_CRITICAL', 'URGENT', 'CRITICAL'] };
      } else if (norm === 'P1') {
        where.priority = { in: ['P1', 'P1_HIGH', 'HIGH'] };
      } else if (norm === 'P2') {
        where.priority = { in: ['P2', 'P2_ROUTINE', 'NORMAL'] };
      } else if (norm === 'P3') {
        where.priority = { in: ['P3', 'P3_INFO', 'LOW', 'INFO'] };
      } else {
        where.priority = priority;
      }
    }

    let items: any[] = [];
    let hasNext = false;
    let nextCursor: string | null = null;
    let total = 0;
    let totalPages = 1;
    let page = 1;

    if (cursor) {
      // High-performance cursor-based pagination
      const fetched = await prisma.notification.findMany({
        where,
        take: limit + 1,
        skip: 1,
        cursor: { id: cursor },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      hasNext = fetched.length > limit;
      if (hasNext) fetched.pop();
      items = fetched;
      nextCursor = hasNext && items.length > 0 ? items[items.length - 1].id : null;
      total = items.length;
      totalPages = hasNext ? 2 : 1;
    } else if (isExplicitPage) {
      // Legacy offset-based pagination
      page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
      const skip = (page - 1) * limit;
      const [fetchedItems, countTotal] = await Promise.all([
        prisma.notification.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take: limit,
        }),
        prisma.notification.count({ where }),
      ]);
      items = fetchedItems;
      total = countTotal;
      totalPages = Math.ceil(total / limit) || 1;
      hasNext = page < totalPages;
      nextCursor = hasNext && items.length > 0 ? items[items.length - 1].id : null;
    } else {
      // First page in cursor-friendly mode (avoids slow count({ where }) scan)
      const fetched = await prisma.notification.findMany({
        where,
        take: limit + 1,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      hasNext = fetched.length > limit;
      if (hasNext) fetched.pop();
      items = fetched;
      nextCursor = hasNext && items.length > 0 ? items[items.length - 1].id : null;
      total = items.length;
      totalPages = hasNext ? 2 : 1;
    }

    const unreadCount = await prisma.notification.count({
      where: { ...userFilter, isRead: false },
    });

    const parsedItems = items.map((item) => {
      let parsedData = item.data;
      if (typeof item.data === 'string') {
        try {
          parsedData = JSON.parse(item.data);
        } catch (_) {}
      }
      return {
        ...item,
        title: item.titleAr || item.titleEn || '',
        body: item.bodyAr || item.bodyEn || '',
        data: parsedData,
      };
    });

    ResponseUtil.success(res, {
      items: parsedItems,
      notifications: parsedItems,
      total,
      unreadCount,
      page,
      limit,
      totalPages,
      hasNext,
      nextCursor,
    });
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 1.1 ADMIN PREFERENCES & PRIORITY ROUTING (§4, §5, §7)
// ==============================================================================

// GET /api/v1/notifications/admin/preferences — Get current admin's comprehensive preferences
router.get('/admin/preferences', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin privileges required');
    const preferences = await notificationPreferenceService.getAdminPreferences(req.user!.userId);
    ResponseUtil.success(res, preferences);
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/notifications/admin/preferences — Update admin preferences
router.put('/admin/preferences', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin privileges required');
    const updated = await notificationPreferenceService.updateAdminPreferences(req.user!.userId, req.body);
    ResponseUtil.success(res, updated, 'Admin preferences updated successfully');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/admin/mute — Temporarily mute non-P0 admin notifications
router.post('/admin/mute', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin privileges required');
    const hours = parseInt(req.body.hours, 10) || 0;
    const result = await notificationPreferenceService.muteAdminNotifications(req.user!.userId, hours);
    ResponseUtil.success(res, result, hours > 0 ? `Notifications muted for ${hours} hours` : 'Notifications unmuted');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/admin/route-alert — Intelligently route alert via RBAC
router.post('/admin/route-alert', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin privileges required');
    const { eventType, category, priority, titleAr, titleEn, messageAr, messageEn, referenceId, incidentId, data } = req.body;
    if (!eventType || !titleAr || !messageAr) {
      return ResponseUtil.badRequest(res, 'eventType, titleAr, and messageAr are required');
    }
    const result = await adminNotificationRouter.routeAndDispatch({
      eventType,
      category,
      priority,
      titleAr,
      titleEn: titleEn || titleAr,
      messageAr,
      messageEn: messageEn || messageAr,
      referenceId,
      incidentId,
      data,
    });
    ResponseUtil.success(res, result, `Alert routed to ${result.recipientsCount} authorized administrators`);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/unread-count — Light & fast unread counter
router.get('/unread-count', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userFilter: any = { userId: req.user!.userId };
    const unreadCount = await prisma.notification.count({
      where: { ...userFilter, isRead: false },
    });
    ResponseUtil.success(res, { unreadCount });
  } catch (error) {
    next(error);
  }
});

// PATCH / PUT / POST /api/v1/notifications/read-all — Mark all as read
router.all('/read-all', async (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'PATCH' && req.method !== 'PUT' && req.method !== 'POST') return next();
  try {
    const userFilter: any = { userId: req.user!.userId };
    await prisma.notification.updateMany({
      where: { ...userFilter, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    try {
      SocketService.get()?.emitNotificationBadge(req.user!.userId, 0);
      SocketService.get()?.emitToUser(req.user!.userId, 'notification:read_all', {});
    } catch (_) {}
    ResponseUtil.success(res, null, 'All notifications marked as read');
  } catch (error) {
    next(error);
  }
});

// PATCH / PUT / POST /api/v1/notifications/:id/read — Mark single as read
router.all('/:id/read', async (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'PATCH' && req.method !== 'PUT' && req.method !== 'POST') return next();
  try {
    const id = String(req.params.id);
    const userFilter: any = { userId: req.user!.userId };
    const notif = await prisma.notification.updateMany({
      where: { id, ...userFilter },
      data: { isRead: true, readAt: new Date() },
    });

    if (notif.count === 0) {
      return ResponseUtil.notFound(res, 'Notification not found');
    }

    try {
      const remainingUnread = await prisma.notification.count({
        where: { ...userFilter, isRead: false },
      });
      SocketService.get()?.emitNotificationBadge(req.user!.userId, remainingUnread);
      SocketService.get()?.emitToUser(req.user!.userId, 'notification:read', { id, unreadCount: remainingUnread });
    } catch (_) {}
    ResponseUtil.success(res, { id, isRead: true });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/notifications/:id — Delete/Archive notification
router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const deleted = await prisma.notification.deleteMany({
      where: { id, userId: req.user!.userId },
    });
    if (deleted.count === 0) {
      return ResponseUtil.notFound(res, 'Notification not found');
    }
    ResponseUtil.success(res, null, 'Notification deleted');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 2. NOTIFICATION PREFERENCES & QUIET HOURS
// ==============================================================================

// GET /api/v1/notifications/preferences
router.get('/preferences', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const preferences = await notificationPreferenceService.getUserPreferences(req.user!.userId);
    ResponseUtil.success(res, preferences);
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/notifications/preferences — Update category preference
router.put('/preferences', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { category, pushEnabled, emailEnabled, smsEnabled, inAppEnabled, quietHoursEnabled, quietHoursStart, quietHoursEnd, timezone } = req.body;
    if (!category) {
      return ResponseUtil.badRequest(res, 'Category is required');
    }

    const updated = await notificationPreferenceService.updateCategoryPreference(
      req.user!.userId,
      category,
      {
        pushEnabled,
        emailEnabled,
        smsEnabled,
        inAppEnabled,
        quietHoursEnabled,
        quietHoursStart,
        quietHoursEnd,
        timezone,
      }
    );
    ResponseUtil.success(res, updated, 'Notification preferences updated');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 3. DEVICE REGISTRY & TOKEN MANAGEMENT
// ==============================================================================

// POST /api/v1/notifications/devices — Register device & token
router.post('/devices', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      deviceId,
      deviceToken,
      platform,
      appType,
      pushProvider,
      browserInfo,
      appVersion,
      locale,
      timezone,
      permissionStatus,
    } = req.body;

    if (!deviceId || !deviceToken || !platform) {
      return ResponseUtil.badRequest(res, 'deviceId, deviceToken, and platform are required');
    }

    const device = await notificationTokenService.registerDevice({
      userId: req.user!.userId,
      deviceId,
      deviceToken,
      platform,
      appType: appType || (req.user!.role === 'SELLER' ? AppType.SELLER : req.user!.role === 'ADMIN' ? AppType.ADMIN : AppType.CUSTOMER),
      pushProvider,
      browserInfo,
      appVersion,
      locale,
      timezone,
      permissionStatus,
    });

    ResponseUtil.success(res, device, 'Device registered successfully');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/devices/refresh — Device heartbeat
router.post('/devices/refresh', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { deviceId } = req.body;
    if (deviceId) {
      await notificationTokenService.touchDevice(req.user!.userId, deviceId);
    }
    ResponseUtil.success(res, null, 'Device heartbeat refreshed');
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/notifications/devices/:deviceId — Unregister device on logout
router.delete('/devices/:deviceId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const deviceId = String(req.params.deviceId);
    await notificationTokenService.deactivateDevice(req.user!.userId, deviceId);
    ResponseUtil.success(res, null, 'Device unregistered');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/token — Backward compatible FCM token registration
router.post('/token', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token, device = 'web' } = req.body;
    if (!token) return ResponseUtil.badRequest(res, 'token is required');

    await notificationTokenService.registerDevice({
      userId: req.user!.userId,
      deviceId: `device_${req.user!.userId}_${device}`,
      deviceToken: token,
      platform: device.toUpperCase(),
      appType: req.user!.role === 'SELLER' ? AppType.SELLER : req.user!.role === 'ADMIN' ? AppType.ADMIN : AppType.CUSTOMER,
    });

    ResponseUtil.success(res, null, 'Push notification token registered');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 4. ADMIN NOTIFICATION PLATFORM MANAGEMENT
// ==============================================================================

// GET /api/v1/notifications/admin/overview
router.get('/admin/overview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const overview = await notificationAnalyticsService.getOverviewStats();
    ResponseUtil.success(res, overview);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/admin/audience-preview
router.get('/admin/audience-preview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const target = (req.query.target as string) || 'ALL';
    const preview = await notificationAnalyticsService.getAudiencePreview(target);
    ResponseUtil.success(res, preview);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/admin/deliveries
router.get('/admin/deliveries', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const logs = await notificationAnalyticsService.getDeliveryLogs();
    ResponseUtil.success(res, logs);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/admin/failures — Dead-Letter Queue
router.get('/admin/failures', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const failures = await notificationAnalyticsService.getFailedDeliveries();
    ResponseUtil.success(res, failures);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/admin/templates
router.get('/admin/templates', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const templates = await notificationTemplateService.listTemplates();
    ResponseUtil.success(res, templates);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/admin/templates
router.post('/admin/templates', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const template = await notificationTemplateService.upsertTemplate(req.body);
    ResponseUtil.success(res, template, 'Notification template saved successfully');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/admin/kill-switch — Emergency kill switch toggle
router.post('/admin/kill-switch', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const { active } = req.body;
    notificationDispatcher.setEmergencyKillSwitch(!!active);
    ResponseUtil.success(res, { active: notificationDispatcher.getEmergencyKillSwitch() }, `Emergency kill switch ${active ? 'activated' : 'deactivated'}`);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/admin/test-send — Test send to admin's own devices
router.post('/admin/test-send', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'ADMIN') return ResponseUtil.forbidden(res, 'Admin access required');
    const { titleAr, titleEn, bodyAr, bodyEn, category = 'ADMIN', priority = 'HIGH', channels } = req.body;

    const event = NotificationEventFactory.adminAlertEvent({
      eventType: 'ADMIN_ALERT',
      recipientId: req.user!.userId,
      titleAr: titleAr || 'إشعار تجريبي من منصة سوقناا',
      titleEn: titleEn || 'Test notification from SOUQNAA platform',
      messageAr: bodyAr || 'هذا إشعار تجريبي للتحقق من سلامة قنوات التوصيل.',
      messageEn: bodyEn || 'This is a test notification verifying delivery channels.',
      priority: priority || 'HIGH',
      data: {
        category,
        deepLink: 'souqnaa://admin/notifications',
      },
    });

    const resolvedChannels = channels && Array.isArray(channels) && channels.length > 0
      ? channels
      : [NotificationChannel.PUSH, NotificationChannel.IN_APP, NotificationChannel.REAL_TIME];
    event.channelsOverride = resolvedChannels;

    const result = await notificationDispatcher.dispatch(event);
    ResponseUtil.success(res, result, 'Test notification dispatched');
  } catch (error) {
    next(error);
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// ADMIN: CENTRALIZED EMAIL & SMS OTP ENGINE MANAGEMENT & MONITORING
// ═══════════════════════════════════════════════════════════════════════════════
router.use('/admin/email', adminEmailRoutes);
router.use('/admin/sms', adminSmsRoutes);

// POST /api/v1/notifications/test-email — Test sending any of the 14 email templates
router.post('/test-email', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { template = 'WELCOME', email, locale = 'ar', data = {} } = req.body;
    let targetEmail = email;
    if (!targetEmail) {
      const user = await prisma.user.findUnique({
        where: { id: req.user!.userId },
        select: { email: true },
      });
      targetEmail = user?.email;
    }

    if (!targetEmail) {
      return ResponseUtil.badRequest(res, 'Target email is required');
    }

    const result = await smtpEmailProvider.sendTemplate(
      targetEmail,
      template as EmailTemplateKey,
      locale,
      {
        ...data,
        name: data.name || 'عميل سوقناا',
        userId: req.user!.userId,
      }
    );

    ResponseUtil.success(res, result, `Test email for template [${template}] processed successfully`);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/test-sms — Test sending OTP or Marketing SMS with compliance check
router.post('/test-sms', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { phone, useCase = 'OTP', message, otpCode = '123456', locale = 'ar' } = req.body;
    let targetPhone = phone;
    if (!targetPhone) {
      const user = await prisma.user.findUnique({
        where: { id: req.user!.userId },
        select: { phone: true },
      });
      targetPhone = user?.phone;
    }

    if (!targetPhone) {
      return ResponseUtil.badRequest(res, 'Target phone number is required');
    }

    let result;
    if (useCase === 'OTP') {
      result = await smsNotificationProvider.sendOtpSms(targetPhone, otpCode, locale);
    } else {
      result = await smsNotificationProvider.send({
        recipientPhone: targetPhone,
        recipientId: req.user!.userId,
        content: {
          titleAr: 'إشعار سوقناا',
          titleEn: 'SOUQNAA Alert',
          bodyAr: message || 'عرض حصري من سوقناا: خصومات كبرى بانتظارك!',
          bodyEn: message || 'Exclusive offer from SOUQNAA: Huge discounts await!',
        },
        metadata: {
          smsUseCase: useCase,
          useCase,
        },
      });
    }

    ResponseUtil.success(res, result, `Test SMS [${useCase}] processed successfully`);
  } catch (error) {
    next(error);
  }
});

export const notificationRoutes = router;

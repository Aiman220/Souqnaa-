import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.middleware';
import { requireAdmin, requireAnyPermission } from '../../middleware/rbac.middleware';
import { validate } from '../../middleware/validate.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { LegalService } from './legal.service';
import { sanitizeLegalHtml } from './legal-html-sanitizer';

export const legalPublicRoutes = Router();
export const legalAdminRoutes = Router();

const actorFromReq = (req: Request) => ({
  id: req.user!.userId,
  email: req.user?.email,
  ipAddress: req.ip || req.socket?.remoteAddress,
  userAgent: req.headers['user-agent'] as string | undefined,
});

// ═══════════════════════════════════════════════════════════════
// PUBLIC & AUTHENTICATED MOBILE/WEB ENDPOINTS (/api/v1/legal)
// Strictly returns PUBLISHED versions only — never drafts!
// ═══════════════════════════════════════════════════════════════

/**
 * GET /api/v1/legal/contact
 * Returns centrally managed legal & support contact channels.
 */
legalPublicRoutes.get('/contact', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const contact = await LegalService.getContactInfo();
    ResponseUtil.success(res, contact);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/legal/documents?audience=CUSTOMER|SELLER&lang=ar|en
 */
legalPublicRoutes.get('/documents', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const audience = LegalService.normalizeAudience((req.query.audience as string) || (req.headers['x-app-type'] as string));
    const lang = LegalService.normalizeLang((req.query.lang as string) || (req.headers['accept-language'] as string));
    const docs = await LegalService.listPublishedDocuments(audience, lang);
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    ResponseUtil.success(res, docs);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/legal/documents/:type?audience=CUSTOMER|SELLER&lang=ar|en
 * Supports ETag / If-None-Match conditional requests.
 */
legalPublicRoutes.get('/documents/:type', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const audience = LegalService.normalizeAudience((req.query.audience as string) || (req.headers['x-app-type'] as string));
    const type = LegalService.normalizeType(String(req.params.type));
    const lang = LegalService.normalizeLang((req.query.lang as string) || (req.headers['accept-language'] as string));
    const doc = await LegalService.getPublishedDocument(audience, type, lang);

    const ifNoneMatch = req.headers['if-none-match'];
    if (ifNoneMatch && ifNoneMatch === doc.etag) {
      res.status(304).end();
      return;
    }

    res.setHeader('ETag', doc.etag);
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    ResponseUtil.success(res, doc);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/legal/acceptance/status?audience=CUSTOMER|SELLER&lang=ar|en
 */
legalPublicRoutes.get('/acceptance/status', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const audience = LegalService.normalizeAudience((req.query.audience as string) || (req.headers['x-app-type'] as string));
    const lang = LegalService.normalizeLang((req.query.lang as string) || (req.headers['accept-language'] as string));
    const status = await LegalService.getAcceptanceStatus(req.user!.userId, audience, lang);
    ResponseUtil.success(res, status);
  } catch (err) {
    next(err);
  }
});

const acceptSchema = z.object({
  body: z.object({
    documentVersionId: z.string().min(1),
    audience: z.enum(['CUSTOMER', 'SELLER']),
    appType: z.enum(['CUSTOMER', 'SELLER', 'WEB']).optional(),
  }),
});

/**
 * POST /api/v1/legal/acceptance/accept
 * Records explicit user acceptance of a published legal document version.
 */
legalPublicRoutes.post(
  '/acceptance/accept',
  authenticate,
  validate(acceptSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { documentVersionId, audience, appType } = req.body;
      const acceptance = await LegalService.recordAcceptance({
        userId: req.user!.userId,
        audience,
        documentVersionId,
        appType: appType || audience,
        ipAddress: req.ip || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'] as string | undefined,
      });
      ResponseUtil.created(res, acceptance, 'تم تسجيل موافقتك على الوثيقة القانونية بنجاح.');
    } catch (err) {
      next(err);
    }
  }
);

// ═══════════════════════════════════════════════════════════════
// ADMIN LEGAL CMS ENDPOINTS (/api/v1/admin/legal)
// Granular RBAC permissions:
//   - legal:view    (viewer)
//   - legal:edit    (editor)
//   - legal:review  (reviewer)
//   - legal:publish (publisher)
// Backward-compatible with settings:manage & SUPER_ADMIN.
// ═══════════════════════════════════════════════════════════════

const canViewLegal = requireAnyPermission('legal:view', 'legal:edit', 'legal:review', 'legal:publish', 'settings:manage');
const canEditLegal = requireAnyPermission('legal:edit', 'legal:publish', 'settings:manage');
const canReviewLegal = requireAnyPermission('legal:review', 'legal:publish', 'settings:manage');
const canPublishLegal = requireAnyPermission('legal:publish', 'settings:manage');

legalAdminRoutes.use(authenticate, requireAdmin);

legalAdminRoutes.get('/documents', canViewLegal, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const docs = await LegalService.adminListDocuments();
    ResponseUtil.success(res, docs);
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.get('/documents/:id', canViewLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const doc = await LegalService.adminGetDocumentDetail(String(req.params.id));
    ResponseUtil.success(res, doc);
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.get('/documents/:id/compare', canViewLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const fromVersionId = String(req.query.from || '');
    const toVersionId = String(req.query.to || '');
    if (!fromVersionId || !toVersionId) {
      throw new AppError('يرجى تحديد الإصدارين للمقارنة (from و to).', 400);
    }
    const lang = LegalService.normalizeLang(req.query.lang as string | undefined);
    const result = await LegalService.adminCompareVersions(
      String(req.params.id),
      fromVersionId,
      toVersionId,
      lang
    );
    ResponseUtil.success(res, result);
  } catch (err) {
    next(err);
  }
});

const createDraftSchema = z.object({
  body: z.object({
    versionLabel: z.string().max(30).optional(),
    titleAr: z.string().min(2).max(200),
    titleEn: z.string().min(2).max(200),
    summaryAr: z.string().max(1500).optional(),
    summaryEn: z.string().max(1500).optional(),
    contentHtmlAr: z.string().max(500000).optional(),
    contentHtmlEn: z.string().max(500000).optional(),
    structuredJsonAr: z.any().optional(),
    structuredJsonEn: z.any().optional(),
    effectiveAt: z.string().nullable().optional(),
    requiresReacceptance: z.boolean().optional(),
    changeNote: z.string().max(1000).optional(),
  }),
});

legalAdminRoutes.post(
  '/documents/:id/drafts',
  canEditLegal,
  validate(createDraftSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const draft = await LegalService.adminCreateDraft(String(req.params.id), req.body, actorFromReq(req));
      ResponseUtil.created(res, draft, 'تم حفظ المسودة بنجاح.');
    } catch (err) {
      next(err);
    }
  }
);

const updateDraftSchema = z.object({
  body: z.object({
    versionLabel: z.string().max(30).optional(),
    titleAr: z.string().min(2).max(200).optional(),
    titleEn: z.string().min(2).max(200).optional(),
    summaryAr: z.string().max(1500).nullable().optional(),
    summaryEn: z.string().max(1500).nullable().optional(),
    contentHtmlAr: z.string().max(500000).optional(),
    contentHtmlEn: z.string().max(500000).optional(),
    structuredJsonAr: z.any().optional(),
    structuredJsonEn: z.any().optional(),
    effectiveAt: z.string().nullable().optional(),
    requiresReacceptance: z.boolean().optional(),
    changeNote: z.string().max(1000).nullable().optional(),
  }),
});

legalAdminRoutes.put(
  '/versions/:versionId',
  canEditLegal,
  validate(updateDraftSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updated = await LegalService.adminUpdateDraft(String(req.params.versionId), req.body, actorFromReq(req));
      ResponseUtil.success(res, updated, 'تم تحديث المسودة بنجاح.');
    } catch (err) {
      next(err);
    }
  }
);

legalAdminRoutes.patch(
  '/versions/:versionId/autosave',
  canEditLegal,
  validate(updateDraftSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updated = await LegalService.adminUpdateDraft(
        String(req.params.versionId),
        req.body,
        actorFromReq(req),
        { isAutosave: true }
      );
      ResponseUtil.success(res, {
        id: updated.id,
        lastAutosavedAt: updated.lastAutosavedAt,
        updatedAt: updated.updatedAt,
      }, 'تم الحفظ التلقائي.');
    } catch (err) {
      next(err);
    }
  }
);

legalAdminRoutes.post('/versions/:versionId/duplicate', canEditLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const dup = await LegalService.adminDuplicateVersion(String(req.params.versionId), actorFromReq(req));
    ResponseUtil.created(res, dup, 'تم نسخ الإصدار إلى مسودة جديدة بنجاح.');
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/preview', canViewLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const htmlAr = typeof req.body?.contentHtmlAr === 'string' ? sanitizeLegalHtml(req.body.contentHtmlAr) : undefined;
    const htmlEn = typeof req.body?.contentHtmlEn === 'string' ? sanitizeLegalHtml(req.body.contentHtmlEn) : undefined;
    ResponseUtil.success(res, {
      contentHtmlAr: htmlAr,
      contentHtmlEn: htmlEn,
      sanitized: true,
    });
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/submit-review', canEditLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await LegalService.adminSubmitForReview(String(req.params.versionId), actorFromReq(req));
    ResponseUtil.success(res, updated, 'تم إرسال المسودة للمراجعة.');
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/review-decision', canReviewLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const decision = req.body?.decision === 'REQUEST_CHANGES' ? 'REQUEST_CHANGES' : 'APPROVE';
    const notes = typeof req.body?.reviewNotes === 'string' ? req.body.reviewNotes : undefined;
    const updated = await LegalService.adminReviewDecision(
      String(req.params.versionId),
      decision,
      notes,
      actorFromReq(req)
    );
    ResponseUtil.success(
      res,
      updated,
      decision === 'APPROVE' ? 'تمت الموافقة على المراجعة.' : 'تمت إعادة المسودة لإجراء التعديلات.'
    );
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/schedule', canPublishLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scheduledPublishAt = req.body?.scheduledPublishAt;
    if (!scheduledPublishAt || typeof scheduledPublishAt !== 'string') {
      throw new AppError('يرجى تحديد تاريخ ووقت النشر المجدول.', 400);
    }
    const updated = await LegalService.adminScheduleVersion(
      String(req.params.versionId),
      scheduledPublishAt,
      actorFromReq(req)
    );
    ResponseUtil.success(res, updated, 'تمت جدولة نشر الإصدار بنجاح.');
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/cancel-schedule', canPublishLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await LegalService.adminCancelSchedule(String(req.params.versionId), actorFromReq(req));
    ResponseUtil.success(res, updated, 'تم إلغاء الجدولة وإعادة الإصدار إلى مسودة.');
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/publish', canPublishLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const published = await LegalService.publishVersion(String(req.params.versionId), actorFromReq(req));
    ResponseUtil.success(res, published, 'تم نشر الإصدار بنجاح وأرشفة الإصدار السابق.');
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/archive', canPublishLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const archived = await LegalService.adminArchiveVersion(String(req.params.versionId), actorFromReq(req));
    ResponseUtil.success(res, archived, 'تمت أرشفة الإصدار بنجاح.');
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.post('/versions/:versionId/rollback', canEditLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const created = await LegalService.adminRollbackToVersion(
      String(req.params.versionId),
      {
        publishImmediately: Boolean(req.body?.publishImmediately),
        changeNote: typeof req.body?.changeNote === 'string' ? req.body.changeNote : undefined,
      },
      actorFromReq(req)
    );
    ResponseUtil.created(
      res,
      created,
      req.body?.publishImmediately
        ? 'تم إنشاء إصدار جديد من النسخة السابقة ونشره بنجاح.'
        : 'تم إنشاء مسودة جديدة مطابقة للنسخة السابقة للمراجعة قبل النشر.'
    );
  } catch (err) {
    next(err);
  }
});

legalAdminRoutes.get('/audit-logs', canViewLegal, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const documentId = req.query.documentId ? String(req.query.documentId) : undefined;
    const limit = parseInt(String(req.query.limit || '50'), 10) || 50;
    const offset = parseInt(String(req.query.offset || '0'), 10) || 0;
    const { total, logs } = await LegalService.adminGetAuditLogs(documentId, limit, offset);
    ResponseUtil.paginated(res, logs, total, Math.floor(offset / limit) + 1, limit);
  } catch (err) {
    next(err);
  }
});

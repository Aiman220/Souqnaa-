import crypto from 'crypto';
import type { LegalAudience, LegalDocumentStatus, LegalDocumentType } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { config } from '../../config';
import { AppError } from '../../middleware/error.middleware';
import { SocketService } from '../../services/websocket/socket.service';
import {
  DEFAULT_LEGAL_DOCUMENTS,
  getDefaultLegalDocument,
} from './legal-default-content';
import {
  canTransitionStatus,
  isVersionMutable,
  sanitizeLegalHtml,
  stripHtmlToText,
} from './legal-html-sanitizer';
import {
  diffStructuredDocuments,
  parseHtmlToStructuredDoc,
  renderStructuredDocToSafeHtml,
  validateAndNormalizeStructuredDoc,
  type StructuredLegalDocument,
} from './legal-structured.util';

const CACHE_TTL_SECONDS = 300; // 5 min; invalidated immediately on publish/rollback

export interface LegalActor {
  id: string;
  email?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface LegalContactInfo {
  supportEmail: string;
  privacyEmail: string;
  supportPhone: string;
  officialWebsite: string;
  isSupportPhoneConfigured: boolean;
  isPrivacyEmailConfigured: boolean;
}

export interface PublishedLegalDocumentDto {
  id: string;
  audience: LegalAudience;
  type: LegalDocumentType;
  slug: string;
  versionId: string;
  versionNumber: number;
  versionLabel: string;
  language: 'ar' | 'en';
  title: string;
  titleAr: string;
  titleEn: string;
  summary: string;
  summaryAr: string;
  summaryEn: string;
  contentHtml: string;
  contentHtmlAr: string;
  contentHtmlEn: string;
  effectiveAt: string;
  publishedAt: string;
  updatedAt: string;
  requiresReacceptance: boolean;
  etag: string;
  source: 'cms' | 'fallback';
  contact: LegalContactInfo;
}

export class LegalService {
  private static cacheKey(audience: LegalAudience, type: LegalDocumentType): string {
    return `legal:pub:${audience}:${type}`;
  }

  private static computeEtag(payload: {
    versionId: string;
    versionLabel: string;
    updatedAt: string;
    audience: string;
    type: string;
  }): string {
    const hash = crypto
      .createHash('sha256')
      .update(`${payload.audience}:${payload.type}:${payload.versionId}:${payload.versionLabel}:${payload.updatedAt}`)
      .digest('hex')
      .slice(0, 16);
    return `"legal-${hash}"`;
  }

  private static isMissingTableError(err: any): boolean {
    const msg = String(err?.message || '');
    return err?.code === 'P2021' || msg.includes('legal_documents') || msg.includes('does not exist');
  }

  static normalizeAudience(raw?: string | null): LegalAudience {
    return String(raw || '').toUpperCase() === 'SELLER' ? 'SELLER' : 'CUSTOMER';
  }

  static normalizeType(raw?: string | null): LegalDocumentType {
    const val = String(raw || '').toUpperCase().replace(/-/g, '_');
    if (val === 'PRIVACY' || val === 'PRIVACY_POLICY') return 'PRIVACY_POLICY';
    if (val === 'TERMS' || val === 'TERMS_CONDITIONS' || val === 'TERMS_AND_CONDITIONS') {
      return 'TERMS_CONDITIONS';
    }
    throw new AppError('نوع الوثيقة القانونية غير مدعوم', 400, 'INVALID_LEGAL_DOC_TYPE');
  }

  static normalizeLang(raw?: string | null): 'ar' | 'en' {
    return String(raw || '').toLowerCase().startsWith('en') ? 'en' : 'ar';
  }

  static async invalidateCache(audience?: LegalAudience, type?: LegalDocumentType): Promise<void> {
    if (audience && type) {
      await redis.del(this.cacheKey(audience, type)).catch(() => {});
      return;
    }
    const keys = [
      this.cacheKey('CUSTOMER', 'PRIVACY_POLICY'),
      this.cacheKey('CUSTOMER', 'TERMS_CONDITIONS'),
      this.cacheKey('SELLER', 'PRIVACY_POLICY'),
      this.cacheKey('SELLER', 'TERMS_CONDITIONS'),
    ];
    await Promise.all(keys.map((k) => redis.del(k).catch(() => {})));
  }

  /**
   * Returns centrally configured contact info from SystemSetting (never hardcoded phone placeholders).
   */
  static async getContactInfo(): Promise<LegalContactInfo> {
    const keys = [
      'support_email',
      'privacy_email',
      'support_phone',
      'official_website',
    ];
    let map = new Map<string, string>();
    try {
      const rows = await prisma.systemSetting.findMany({
        where: { key: { in: keys } },
      });
      map = new Map(rows.map((r) => [r.key, r.value.trim()]));
    } catch (_) {}

    const supportEmail = map.get('support_email') || '';
    const privacyEmail = map.get('privacy_email') || '';
    const supportPhone = map.get('support_phone') || '';
    const officialWebsite = map.get('official_website') || config.domains.webBaseUrl;

    const isPlaceholderPhone =
      !supportPhone ||
      /\+967\s*770\s*000\s*000/.test(supportPhone) ||
      /\+966500000000/.test(supportPhone);

    return {
      supportEmail,
      privacyEmail: privacyEmail || supportEmail,
      supportPhone: isPlaceholderPhone ? '' : supportPhone,
      officialWebsite,
      isSupportPhoneConfigured: !isPlaceholderPhone,
      isPrivacyEmailConfigured: Boolean(privacyEmail || supportEmail),
    };
  }

  /**
   * Ensures the 4 core document slots exist in PostgreSQL when tables are migrated.
   * Never overwrites existing admin-edited or published content.
   */
  static async ensureDocumentSlots(): Promise<void> {
    for (const spec of DEFAULT_LEGAL_DOCUMENTS) {
      const existing = await prisma.legalDocument.findUnique({
        where: {
          audience_type: {
            audience: spec.audience,
            type: spec.type,
          },
        },
      });
      if (!existing) {
        const doc = await prisma.legalDocument.create({
          data: {
            audience: spec.audience,
            type: spec.type,
            slug: spec.slug,
            isActive: true,
          },
        });
        await prisma.legalDocumentAuditLog.create({
          data: {
            documentId: doc.id,
            action: 'DOCUMENT_SLOT_INITIALIZED',
            detailsJson: JSON.stringify({ slug: spec.slug, note: 'No version auto-published; admin controls publication.' }),
          },
        });
      }
    }
  }

  /**
   * Public retrieval of the CURRENT PUBLISHED version only.
   * Drafts, in-review, and scheduled versions are NEVER returned.
   */
  static async getPublishedDocument(
    audience: LegalAudience,
    type: LegalDocumentType,
    lang: 'ar' | 'en'
  ): Promise<PublishedLegalDocumentDto> {
    const contact = await this.getContactInfo();
    const cacheKey = this.cacheKey(audience, type);

    // 1. Check Redis cache
    try {
      const cachedRaw = await redis.get(cacheKey);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw) as Omit<PublishedLegalDocumentDto, 'language' | 'title' | 'summary' | 'contentHtml' | 'contact'>;
        return {
          ...parsed,
          language: lang,
          title: lang === 'en' ? parsed.titleEn : parsed.titleAr,
          summary: lang === 'en' ? parsed.summaryEn : parsed.summaryAr,
          contentHtml: lang === 'en' ? parsed.contentHtmlEn : parsed.contentHtmlAr,
          contact,
        } as PublishedLegalDocumentDto;
      }
    } catch (_) {}

    // 2. Query PostgreSQL for PUBLISHED version only
    try {
      const doc = await prisma.legalDocument.findUnique({
        where: { audience_type: { audience, type } },
        include: {
          versions: {
            where: { status: 'PUBLISHED' },
            orderBy: [{ versionNumber: 'desc' }],
            take: 1,
          },
        },
      });

      const published = doc?.currentPublishedVersionId
        ? await prisma.legalDocumentVersion.findFirst({
            where: {
              id: doc.currentPublishedVersionId,
              documentId: doc.id,
              status: 'PUBLISHED',
            },
          })
        : doc?.versions?.[0] || null;

      if (doc && doc.isActive && published) {
        const safeAr = sanitizeLegalHtml(published.contentHtmlAr);
        const safeEn = sanitizeLegalHtml(published.contentHtmlEn);
        const effectiveAt = (published.effectiveAt || published.publishedAt || published.createdAt).toISOString();
        const publishedAt = (published.publishedAt || published.createdAt).toISOString();
        const updatedAt = published.updatedAt.toISOString();
        const etag = this.computeEtag({
          versionId: published.id,
          versionLabel: published.versionLabel,
          updatedAt,
          audience,
          type,
        });

        const basePayload = {
          id: doc.id,
          audience,
          type,
          slug: doc.slug,
          versionId: published.id,
          versionNumber: published.versionNumber,
          versionLabel: published.versionLabel,
          titleAr: published.titleAr,
          titleEn: published.titleEn,
          summaryAr: published.summaryAr || '',
          summaryEn: published.summaryEn || '',
          contentHtmlAr: safeAr,
          contentHtmlEn: safeEn,
          effectiveAt,
          publishedAt,
          updatedAt,
          requiresReacceptance: published.requiresReacceptance,
          etag,
          source: 'cms' as const,
        };

        await redis.set(cacheKey, JSON.stringify(basePayload), CACHE_TTL_SECONDS).catch(() => {});

        return {
          ...basePayload,
          language: lang,
          title: lang === 'en' ? basePayload.titleEn : basePayload.titleAr,
          summary: lang === 'en' ? basePayload.summaryEn : basePayload.summaryAr,
          contentHtml: lang === 'en' ? basePayload.contentHtmlEn : basePayload.contentHtmlAr,
          contact,
        };
      }
    } catch (err) {
      if (!this.isMissingTableError(err)) {
        console.warn('[LegalService] Falling back to bundled document due to DB read error:', (err as any)?.message);
      }
    }

    // 3. Fallback to bundled verified document (never exposes drafts!)
    const fallback = getDefaultLegalDocument(audience, type);
    if (!fallback) {
      throw new AppError('الوثيقة القانونية غير متوفرة حالياً', 404);
    }

    const safeAr = sanitizeLegalHtml(fallback.contentHtmlAr);
    const safeEn = sanitizeLegalHtml(fallback.contentHtmlEn);
    const versionId = `bundled-${fallback.slug}-${fallback.versionLabel}`;
    const etag = this.computeEtag({
      versionId,
      versionLabel: fallback.versionLabel,
      updatedAt: fallback.effectiveAt,
      audience,
      type,
    });

    return {
      id: `bundled-${fallback.slug}`,
      audience,
      type,
      slug: fallback.slug,
      versionId,
      versionNumber: 1,
      versionLabel: fallback.versionLabel,
      language: lang,
      title: lang === 'en' ? fallback.titleEn : fallback.titleAr,
      titleAr: fallback.titleAr,
      titleEn: fallback.titleEn,
      summary: lang === 'en' ? fallback.summaryEn : fallback.summaryAr,
      summaryAr: fallback.summaryAr,
      summaryEn: fallback.summaryEn,
      contentHtml: lang === 'en' ? safeEn : safeAr,
      contentHtmlAr: safeAr,
      contentHtmlEn: safeEn,
      effectiveAt: fallback.effectiveAt,
      publishedAt: fallback.effectiveAt,
      updatedAt: fallback.effectiveAt,
      requiresReacceptance: false,
      etag,
      source: 'fallback',
      contact,
    };
  }

  static async listPublishedDocuments(audience: LegalAudience, lang: 'ar' | 'en') {
    const [privacy, terms] = await Promise.all([
      this.getPublishedDocument(audience, 'PRIVACY_POLICY', lang),
      this.getPublishedDocument(audience, 'TERMS_CONDITIONS', lang),
    ]);
    return [privacy, terms];
  }

  /**
   * Returns published documents requiring explicit re-acceptance for the authenticated user & audience.
   * Strictly separates CUSTOMER and SELLER acceptances.
   */
  static async getAcceptanceStatus(userId: string, audience: LegalAudience, lang: 'ar' | 'en') {
    const docs = await this.listPublishedDocuments(audience, lang);
    const cmsDocs = docs.filter((d) => d.source === 'cms');

    if (cmsDocs.length === 0) {
      return {
        audience,
        requiresAction: false,
        pendingDocuments: [],
        acceptedDocuments: [],
      };
    }

    let acceptedVersionIds = new Set<string>();
    let acceptedRecords: any[] = [];
    try {
      acceptedRecords = await prisma.legalDocumentAcceptance.findMany({
        where: {
          userId,
          audience,
          documentVersionId: { in: cmsDocs.map((d) => d.versionId) },
        },
      });
      acceptedVersionIds = new Set(acceptedRecords.map((a) => a.documentVersionId));
    } catch (err) {
      if (this.isMissingTableError(err)) {
        return { audience, requiresAction: false, pendingDocuments: [], acceptedDocuments: [] };
      }
      throw err;
    }

    const pendingDocuments = cmsDocs
      .filter((d) => d.requiresReacceptance && !acceptedVersionIds.has(d.versionId))
      .map((d) => ({
        documentId: d.id,
        type: d.type,
        audience: d.audience,
        versionId: d.versionId,
        versionLabel: d.versionLabel,
        title: d.title,
        summary: d.summary,
        effectiveAt: d.effectiveAt,
      }));

    return {
      audience,
      requiresAction: pendingDocuments.length > 0,
      pendingDocuments,
      acceptedDocuments: acceptedRecords.map((a) => ({
        documentType: a.documentType,
        documentVersionId: a.documentVersionId,
        versionLabel: a.versionLabel,
        acceptedAt: a.acceptedAt,
        appType: a.appType,
      })),
    };
  }

  /**
   * Records explicit user acceptance of a PUBLISHED version.
   * Rejects drafts, unpublished versions, and mismatched audiences.
   */
  static async recordAcceptance(params: {
    userId: string;
    audience: LegalAudience;
    documentVersionId: string;
    appType: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    const version = await prisma.legalDocumentVersion.findUnique({
      where: { id: params.documentVersionId },
      include: { document: true },
    });

    if (!version || version.status !== 'PUBLISHED') {
      throw new AppError('لا يمكن قبول إصدار غير منشور من الوثيقة.', 400, 'VERSION_NOT_PUBLISHED');
    }
    if (version.document.audience !== params.audience) {
      throw new AppError('عدم تطابق الجمهور المستهدف مع الوثيقة المطلوبة.', 403, 'AUDIENCE_MISMATCH');
    }

    const acceptance = await prisma.legalDocumentAcceptance.upsert({
      where: {
        userId_documentVersionId_audience: {
          userId: params.userId,
          documentVersionId: version.id,
          audience: params.audience,
        },
      },
      update: {},
      create: {
        userId: params.userId,
        audience: params.audience,
        documentId: version.documentId,
        documentType: version.document.type,
        documentVersionId: version.id,
        versionLabel: version.versionLabel,
        appType: params.appType.toUpperCase(),
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
    });

    return acceptance;
  }

  /**
   * Customer account deletion eligibility pre-check (never mutates records).
   */
  static async checkCustomerDeletionEligibility(userId: string) {
    const blockingReasonsAr: string[] = [];
    const blockingReasonsEn: string[] = [];

    const activeOrderStatuses = [
      'PENDING',
      'CONFIRMED',
      'PROCESSING',
      'READY_TO_SHIP',
      'SHIPPED',
      'CANCELLATION_REQUESTED',
      'RETURN_REQUESTED',
      'RETURN_APPROVED',
      'REFUND_PENDING',
    ] as const;

    const [activeOrdersCount, activeRefundsCount, openDisputesCount] = await Promise.all([
      prisma.order.count({
        where: {
          userId,
          status: { in: activeOrderStatuses as any },
        },
      }),
      prisma.refundRequest
        .count({
          where: {
            customerId: userId,
            status: {
              in: [
                'PENDING_SELLER',
                'SELLER_APPROVED',
                'DISPUTED',
                'ADMIN_REVIEW',
                'PROCESSING',
              ] as any,
            },
          },
        })
        .catch(() => 0),
      prisma.dispute
        .count({
          where: {
            customerId: userId,
            status: { in: ['OPEN', 'UNDER_REVIEW', 'ESCALATED'] as any },
          },
        })
        .catch(() => 0),
    ]);

    let walletBalance = 0;
    try {
      const wallet = await prisma.walletAccount.findUnique({ where: { userId } });
      walletBalance = Number(wallet?.availableBalance || 0) + Number(wallet?.pendingBalance || 0);
    } catch (_) {}

    if (activeOrdersCount > 0) {
      blockingReasonsAr.push(`لديك ${activeOrdersCount} طلب/طلبات نشطة أو قيد التنفيذ أو الشحن.`);
      blockingReasonsEn.push(`You have ${activeOrdersCount} active or in-progress order(s).`);
    }
    if (activeRefundsCount > 0) {
      blockingReasonsAr.push(`لديك ${activeRefundsCount} طلب/طلبات استرجاع أو استرداد قيد المراجعة.`);
      blockingReasonsEn.push(`You have ${activeRefundsCount} active refund request(s).`);
    }
    if (openDisputesCount > 0) {
      blockingReasonsAr.push(`لديك ${openDisputesCount} نزاع/نزاعات مفتوحة قيد المعالجة.`);
      blockingReasonsEn.push(`You have ${openDisputesCount} open dispute(s).`);
    }
    if (walletBalance > 0) {
      blockingReasonsAr.push(`لديك رصيد متبقٍ في محفظة سوقناا بقيمة ${walletBalance.toFixed(2)}. يرجى تسويته أو استخدامه أولاً.`);
      blockingReasonsEn.push(`You have a remaining wallet balance of ${walletBalance.toFixed(2)}. Please settle or use it first.`);
    }

    return {
      eligible: blockingReasonsAr.length === 0,
      activeOrdersCount,
      activeRefundsCount,
      openDisputesCount,
      walletBalance,
      reasonsAr: blockingReasonsAr,
      reasonsEn: blockingReasonsEn,
      retentionNoticeAr:
        'يؤدي حذف الحساب إلى إيقاف الدخول وإلغاء جميع الجلسات فوراً. قد يتم الاحتفاظ بسجلات الطلبات والفواتير والمعاملات المالية والتدقيق فقط بالقدر المطلوب قانوناً.',
      retentionNoticeEn:
        'Account deletion deactivates access and revokes all active sessions immediately. Order, invoice, financial, and audit records may be retained strictly as required by law.',
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // ADMIN CMS OPERATIONS (Require admin auth + settings:manage)
  // ═══════════════════════════════════════════════════════════════

  private static async writeAudit(params: {
    documentId: string;
    documentVersionId?: string | null;
    actor: LegalActor;
    action: string;
    fromStatus?: LegalDocumentStatus | null;
    toStatus?: LegalDocumentStatus | null;
    details?: Record<string, any>;
  }) {
    await prisma.legalDocumentAuditLog.create({
      data: {
        documentId: params.documentId,
        documentVersionId: params.documentVersionId || null,
        actorId: params.actor.id,
        action: params.action,
        fromStatus: params.fromStatus || null,
        toStatus: params.toStatus || null,
        detailsJson: params.details ? JSON.stringify(params.details) : null,
        ipAddress: params.actor.ipAddress,
        userAgent: params.actor.userAgent,
      },
    });
    // Mirror critical publishing events into the central platform AuditLog
    await prisma.auditLog
      .create({
        data: {
          userId: params.actor.id,
          action: `LEGAL_${params.action}`,
          resource: 'legal_documents',
          ipAddress: params.actor.ipAddress,
          userAgent: params.actor.userAgent,
          details: JSON.stringify({
            documentId: params.documentId,
            documentVersionId: params.documentVersionId,
            fromStatus: params.fromStatus,
            toStatus: params.toStatus,
            ...(params.details || {}),
          }),
        },
      })
      .catch(() => {});
  }

  static async adminListDocuments() {
    await this.ensureDocumentSlots();
    const docs = await prisma.legalDocument.findMany({
      orderBy: [{ audience: 'asc' }, { type: 'asc' }],
      include: {
        versions: {
          orderBy: { versionNumber: 'desc' },
          select: {
            id: true,
            versionNumber: true,
            versionLabel: true,
            status: true,
            titleAr: true,
            titleEn: true,
            effectiveAt: true,
            scheduledPublishAt: true,
            publishedAt: true,
            requiresReacceptance: true,
            changeNote: true,
            rolledBackFromVersionId: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        _count: {
          select: { versions: true, acceptances: true },
        },
      },
    });
    return docs.map((doc) => ({
      ...doc,
      currentPublishedVersion:
        doc.versions.find((v) => v.id === doc.currentPublishedVersionId) ||
        doc.versions.find((v) => v.status === 'PUBLISHED') ||
        null,
      latestDraftVersion:
        doc.versions.find((v) => v.status === 'DRAFT' || v.status === 'IN_REVIEW' || v.status === 'SCHEDULED') ||
        null,
      defaultTemplateAvailable: Boolean(getDefaultLegalDocument(doc.audience, doc.type)),
    }));
  }

  static async adminGetDocumentDetail(documentId: string) {
    const doc = await prisma.legalDocument.findUnique({
      where: { id: documentId },
      include: {
        versions: {
          orderBy: { versionNumber: 'desc' },
        },
        auditLogs: {
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
        _count: { select: { acceptances: true } },
      },
    });
    if (!doc) throw new AppError('الوثيقة غير موجودة', 404);
    const defaultTemplate = getDefaultLegalDocument(doc.audience, doc.type) || null;
    return {
      ...doc,
      defaultTemplate: defaultTemplate
        ? {
            ...defaultTemplate,
            structuredJsonAr: JSON.stringify(
              parseHtmlToStructuredDoc(
                defaultTemplate.contentHtmlAr,
                'ar',
                defaultTemplate.titleAr,
                defaultTemplate.summaryAr
              )
            ),
            structuredJsonEn: JSON.stringify(
              parseHtmlToStructuredDoc(
                defaultTemplate.contentHtmlEn,
                'en',
                defaultTemplate.titleEn,
                defaultTemplate.summaryEn
              )
            ),
          }
        : null,
    };
  }

  private static resolveStructuredAndHtml(params: {
    structuredJson?: unknown;
    contentHtml?: string;
    lang: 'ar' | 'en';
    title: string;
    summary?: string | null;
  }): { html: string; structuredJson: string; structured: StructuredLegalDocument } {
    if (params.structuredJson !== undefined && params.structuredJson !== null && params.structuredJson !== '') {
      const rawObj =
        typeof params.structuredJson === 'string'
          ? JSON.parse(params.structuredJson)
          : params.structuredJson;
      const normalized = validateAndNormalizeStructuredDoc(rawObj, params.lang);
      const html = renderStructuredDocToSafeHtml(normalized);
      return { html, structuredJson: JSON.stringify(normalized), structured: normalized };
    }
    const cleanHtml = sanitizeLegalHtml(params.contentHtml || '');
    const parsed = parseHtmlToStructuredDoc(cleanHtml, params.lang, params.title, params.summary || '');
    return { html: cleanHtml, structuredJson: JSON.stringify(parsed), structured: parsed };
  }

  static async adminCreateDraft(
    documentId: string,
    payload: {
      versionLabel?: string;
      titleAr: string;
      titleEn: string;
      summaryAr?: string;
      summaryEn?: string;
      contentHtmlAr?: string;
      contentHtmlEn?: string;
      structuredJsonAr?: unknown;
      structuredJsonEn?: unknown;
      effectiveAt?: string | null;
      requiresReacceptance?: boolean;
      changeNote?: string;
    },
    actor: LegalActor
  ) {
    const doc = await prisma.legalDocument.findUnique({
      where: { id: documentId },
      include: {
        versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
      },
    });
    if (!doc) throw new AppError('الوثيقة غير موجودة', 404);

    const nextNum = (doc.versions[0]?.versionNumber || 0) + 1;
    const versionLabel = payload.versionLabel?.trim() || `${nextNum}.0`;

    const ar = this.resolveStructuredAndHtml({
      structuredJson: payload.structuredJsonAr,
      contentHtml: payload.contentHtmlAr,
      lang: 'ar',
      title: payload.titleAr.trim(),
      summary: payload.summaryAr,
    });
    const en = this.resolveStructuredAndHtml({
      structuredJson: payload.structuredJsonEn,
      contentHtml: payload.contentHtmlEn,
      lang: 'en',
      title: payload.titleEn.trim(),
      summary: payload.summaryEn,
    });

    if (!stripHtmlToText(ar.html) || !stripHtmlToText(en.html)) {
      throw new AppError('محتوى الوثيقة باللغتين العربية والإنجليزية مطلوب.', 400);
    }

    // Safeguard: never auto-force re-acceptance for Privacy Policy edits unless explicitly requested on Terms
    const safeRequiresReacceptance =
      doc.type === 'PRIVACY_POLICY' ? false : Boolean(payload.requiresReacceptance);

    const draft = await prisma.legalDocumentVersion.create({
      data: {
        documentId: doc.id,
        versionNumber: nextNum,
        versionLabel,
        status: 'DRAFT',
        titleAr: payload.titleAr.trim(),
        titleEn: payload.titleEn.trim(),
        summaryAr: payload.summaryAr?.trim() || null,
        summaryEn: payload.summaryEn?.trim() || null,
        contentHtmlAr: ar.html,
        contentHtmlEn: en.html,
        structuredJsonAr: ar.structuredJson,
        structuredJsonEn: en.structuredJson,
        schemaVersion: 1,
        effectiveAt: payload.effectiveAt ? new Date(payload.effectiveAt) : null,
        requiresReacceptance: safeRequiresReacceptance,
        changeNote: payload.changeNote?.trim() || null,
        createdById: actor.id,
      },
    });

    await this.writeAudit({
      documentId: doc.id,
      documentVersionId: draft.id,
      actor,
      action: 'DRAFT_CREATED',
      toStatus: 'DRAFT',
      details: {
        versionNumber: draft.versionNumber,
        versionLabel: draft.versionLabel,
        structuredSectionsAr: ar.structured.sections.length,
        structuredSectionsEn: en.structured.sections.length,
      },
    });

    return draft;
  }

  static async adminUpdateDraft(
    versionId: string,
    payload: {
      versionLabel?: string;
      titleAr?: string;
      titleEn?: string;
      summaryAr?: string | null;
      summaryEn?: string | null;
      contentHtmlAr?: string;
      contentHtmlEn?: string;
      structuredJsonAr?: unknown;
      structuredJsonEn?: unknown;
      effectiveAt?: string | null;
      requiresReacceptance?: boolean;
      changeNote?: string | null;
    },
    actor: LegalActor,
    options: { isAutosave?: boolean } = {}
  ) {
    const version = await prisma.legalDocumentVersion.findUnique({
      where: { id: versionId },
      include: { document: true },
    });
    if (!version) throw new AppError('الإصدار غير موجود', 404);

    if (!isVersionMutable(version.status)) {
      throw new AppError(
        'لا يمكن تعديل إصدار منشور أو مجدول أو مؤرشف. الإصدارات المنشورة غير قابلة للتعديل — أنشئ مسودة جديدة.',
        409,
        'LEGAL_VERSION_IMMUTABLE'
      );
    }

    let nextHtmlAr: string | undefined;
    let nextStructuredAr: string | undefined;
    if (payload.structuredJsonAr !== undefined || payload.contentHtmlAr !== undefined) {
      const ar = this.resolveStructuredAndHtml({
        structuredJson: payload.structuredJsonAr,
        contentHtml: payload.contentHtmlAr ?? version.contentHtmlAr,
        lang: 'ar',
        title: (payload.titleAr ?? version.titleAr).trim(),
        summary: payload.summaryAr !== undefined ? payload.summaryAr : version.summaryAr,
      });
      nextHtmlAr = ar.html;
      nextStructuredAr = ar.structuredJson;
    }

    let nextHtmlEn: string | undefined;
    let nextStructuredEn: string | undefined;
    if (payload.structuredJsonEn !== undefined || payload.contentHtmlEn !== undefined) {
      const en = this.resolveStructuredAndHtml({
        structuredJson: payload.structuredJsonEn,
        contentHtml: payload.contentHtmlEn ?? version.contentHtmlEn,
        lang: 'en',
        title: (payload.titleEn ?? version.titleEn).trim(),
        summary: payload.summaryEn !== undefined ? payload.summaryEn : version.summaryEn,
      });
      nextHtmlEn = en.html;
      nextStructuredEn = en.structuredJson;
    }

    const updated = await prisma.legalDocumentVersion.update({
      where: { id: versionId },
      data: {
        ...(payload.versionLabel !== undefined ? { versionLabel: payload.versionLabel.trim() } : {}),
        ...(payload.titleAr !== undefined ? { titleAr: payload.titleAr.trim() } : {}),
        ...(payload.titleEn !== undefined ? { titleEn: payload.titleEn.trim() } : {}),
        ...(payload.summaryAr !== undefined ? { summaryAr: payload.summaryAr ? payload.summaryAr.trim() : null } : {}),
        ...(payload.summaryEn !== undefined ? { summaryEn: payload.summaryEn ? payload.summaryEn.trim() : null } : {}),
        ...(nextHtmlAr !== undefined ? { contentHtmlAr: nextHtmlAr, structuredJsonAr: nextStructuredAr } : {}),
        ...(nextHtmlEn !== undefined ? { contentHtmlEn: nextHtmlEn, structuredJsonEn: nextStructuredEn } : {}),
        ...(payload.effectiveAt !== undefined
          ? { effectiveAt: payload.effectiveAt ? new Date(payload.effectiveAt) : null }
          : {}),
        ...(payload.requiresReacceptance !== undefined
          ? {
              requiresReacceptance:
                version.document.type === 'PRIVACY_POLICY' ? false : Boolean(payload.requiresReacceptance),
            }
          : {}),
        ...(payload.changeNote !== undefined ? { changeNote: payload.changeNote ? payload.changeNote.trim() : null } : {}),
        ...(options.isAutosave ? { lastAutosavedAt: new Date() } : {}),
      },
    });

    if (!options.isAutosave) {
      await this.writeAudit({
        documentId: version.documentId,
        documentVersionId: version.id,
        actor,
        action: 'DRAFT_UPDATED',
        fromStatus: version.status,
        toStatus: updated.status,
        details: { versionLabel: updated.versionLabel },
      });
    }

    return updated;
  }

  static async adminDuplicateVersion(versionId: string, actor: LegalActor) {
    const source = await prisma.legalDocumentVersion.findUnique({
      where: { id: versionId },
      include: {
        document: { include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } },
      },
    });
    if (!source) throw new AppError('الإصدار غير موجود', 404);

    const nextNum = (source.document.versions[0]?.versionNumber || 0) + 1;
    const dup = await prisma.legalDocumentVersion.create({
      data: {
        documentId: source.documentId,
        versionNumber: nextNum,
        versionLabel: `${nextNum}.0`,
        status: 'DRAFT',
        titleAr: source.titleAr,
        titleEn: source.titleEn,
        summaryAr: source.summaryAr,
        summaryEn: source.summaryEn,
        contentHtmlAr: source.contentHtmlAr,
        contentHtmlEn: source.contentHtmlEn,
        structuredJsonAr: source.structuredJsonAr,
        structuredJsonEn: source.structuredJsonEn,
        schemaVersion: source.schemaVersion || 1,
        effectiveAt: new Date(),
        requiresReacceptance:
          source.document.type === 'PRIVACY_POLICY' ? false : source.requiresReacceptance,
        changeNote: `Duplicated from version ${source.versionLabel}`,
        createdById: actor.id,
      },
    });

    await this.writeAudit({
      documentId: source.documentId,
      documentVersionId: dup.id,
      actor,
      action: 'VERSION_DUPLICATED',
      toStatus: 'DRAFT',
      details: { sourceVersionId: source.id, sourceVersionLabel: source.versionLabel, newVersionLabel: dup.versionLabel },
    });

    return dup;
  }

  static async adminReviewDecision(
    versionId: string,
    decision: 'APPROVE' | 'REQUEST_CHANGES',
    reviewNotes: string | undefined,
    actor: LegalActor
  ) {
    const version = await prisma.legalDocumentVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new AppError('الإصدار غير موجود', 404);
    if (version.status !== 'IN_REVIEW') {
      throw new AppError('هذا الإصدار ليس في حالة مراجعة حالياً.', 409, 'NOT_IN_REVIEW');
    }

    const nextStatus = decision === 'APPROVE' ? 'IN_REVIEW' : 'DRAFT';
    const updated = await prisma.legalDocumentVersion.update({
      where: { id: versionId },
      data: {
        status: nextStatus,
        reviewedById: actor.id,
        reviewNotes: reviewNotes?.trim() || null,
      },
    });

    await this.writeAudit({
      documentId: version.documentId,
      documentVersionId: version.id,
      actor,
      action: decision === 'APPROVE' ? 'REVIEW_APPROVED' : 'REVIEW_CHANGES_REQUESTED',
      fromStatus: version.status,
      toStatus: nextStatus,
      details: { versionLabel: version.versionLabel, reviewNotes: reviewNotes?.trim() || '' },
    });

    return updated;
  }

  static async adminArchiveVersion(versionId: string, actor: LegalActor) {
    const version = await prisma.legalDocumentVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new AppError('الإصدار غير موجود', 404);
    if (version.status === 'ARCHIVED') {
      return version;
    }
    if (version.status !== 'PUBLISHED') {
      throw new AppError('يمكن أرشفة الإصدارات المنشورة فقط.', 409, 'INVALID_STATUS_TRANSITION');
    }

    const updated = await prisma.legalDocumentVersion.update({
      where: { id: versionId },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });

    await this.invalidateCache();
    await this.writeAudit({
      documentId: version.documentId,
      documentVersionId: version.id,
      actor,
      action: 'ARCHIVED',
      fromStatus: 'PUBLISHED',
      toStatus: 'ARCHIVED',
      details: { versionLabel: version.versionLabel },
    });

    return updated;
  }

  static async adminCompareVersions(
    documentId: string,
    fromVersionId: string,
    toVersionId: string,
    lang: 'ar' | 'en'
  ) {
    const [fromVer, toVer] = await Promise.all([
      prisma.legalDocumentVersion.findFirst({ where: { id: fromVersionId, documentId } }),
      prisma.legalDocumentVersion.findFirst({ where: { id: toVersionId, documentId } }),
    ]);
    if (!fromVer || !toVer) {
      throw new AppError('لم يتم العثور على أحد الإصدارين للمقارنة.', 404);
    }

    const parseDoc = (v: typeof fromVer): StructuredLegalDocument => {
      const rawJson = lang === 'ar' ? v.structuredJsonAr : v.structuredJsonEn;
      if (rawJson) {
        try {
          return validateAndNormalizeStructuredDoc(JSON.parse(rawJson), lang);
        } catch (_) {}
      }
      return parseHtmlToStructuredDoc(
        lang === 'ar' ? v.contentHtmlAr : v.contentHtmlEn,
        lang,
        lang === 'ar' ? v.titleAr : v.titleEn,
        (lang === 'ar' ? v.summaryAr : v.summaryEn) || ''
      );
    };

    const metadataPairs = [
      { field: 'versionLabel', before: fromVer.versionLabel, after: toVer.versionLabel },
      { field: 'status', before: fromVer.status, after: toVer.status },
      {
        field: 'effectiveAt',
        before: fromVer.effectiveAt ? fromVer.effectiveAt.toISOString().slice(0, 10) : '',
        after: toVer.effectiveAt ? toVer.effectiveAt.toISOString().slice(0, 10) : '',
      },
      {
        field: 'requiresReacceptance',
        before: String(fromVer.requiresReacceptance),
        after: String(toVer.requiresReacceptance),
      },
      {
        field: lang === 'ar' ? 'titleAr' : 'titleEn',
        before: lang === 'ar' ? fromVer.titleAr : fromVer.titleEn,
        after: lang === 'ar' ? toVer.titleAr : toVer.titleEn,
      },
      { field: 'changeNote', before: fromVer.changeNote || '', after: toVer.changeNote || '' },
    ];

    const diff = diffStructuredDocuments(parseDoc(fromVer), parseDoc(toVer), metadataPairs);
    return {
      fromVersion: { id: fromVer.id, versionLabel: fromVer.versionLabel, status: fromVer.status },
      toVersion: { id: toVer.id, versionLabel: toVer.versionLabel, status: toVer.status },
      diff,
    };
  }

  static async adminSubmitForReview(versionId: string, actor: LegalActor) {
    const version = await prisma.legalDocumentVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new AppError('الإصدار غير موجود', 404);
    if (!canTransitionStatus(version.status, 'IN_REVIEW')) {
      throw new AppError('انتقال الحالة غير مسموح لهذا الإصدار.', 409, 'INVALID_STATUS_TRANSITION');
    }

    const updated = await prisma.legalDocumentVersion.update({
      where: { id: versionId },
      data: { status: 'IN_REVIEW', reviewedById: actor.id },
    });

    await this.writeAudit({
      documentId: version.documentId,
      documentVersionId: version.id,
      actor,
      action: 'SUBMITTED_REVIEW',
      fromStatus: version.status,
      toStatus: 'IN_REVIEW',
      details: { versionLabel: version.versionLabel },
    });

    return updated;
  }

  static async adminScheduleVersion(versionId: string, scheduledPublishAtIso: string, actor: LegalActor) {
    const version = await prisma.legalDocumentVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new AppError('الإصدار غير موجود', 404);
    if (!canTransitionStatus(version.status, 'SCHEDULED')) {
      throw new AppError('لا يمكن جدولة إصدار منشور أو مؤرشف.', 409, 'INVALID_STATUS_TRANSITION');
    }

    const scheduledDate = new Date(scheduledPublishAtIso);
    if (Number.isNaN(scheduledDate.getTime()) || scheduledDate.getTime() <= Date.now()) {
      throw new AppError('تاريخ الجدولة يجب أن يكون في المستقبل.', 400, 'INVALID_SCHEDULE_DATE');
    }

    const updated = await prisma.legalDocumentVersion.update({
      where: { id: versionId },
      data: {
        status: 'SCHEDULED',
        scheduledPublishAt: scheduledDate,
        effectiveAt: version.effectiveAt || scheduledDate,
      },
    });

    await this.writeAudit({
      documentId: version.documentId,
      documentVersionId: version.id,
      actor,
      action: 'SCHEDULED',
      fromStatus: version.status,
      toStatus: 'SCHEDULED',
      details: { scheduledPublishAt: scheduledDate.toISOString(), versionLabel: version.versionLabel },
    });

    return updated;
  }

  static async adminCancelSchedule(versionId: string, actor: LegalActor) {
    const version = await prisma.legalDocumentVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new AppError('الإصدار غير موجود', 404);
    if (version.status !== 'SCHEDULED') {
      throw new AppError('هذا الإصدار ليس مجدولاً للنشر.', 409, 'NOT_SCHEDULED');
    }

    const updated = await prisma.legalDocumentVersion.update({
      where: { id: versionId },
      data: {
        status: 'DRAFT',
        scheduledPublishAt: null,
      },
    });

    await this.writeAudit({
      documentId: version.documentId,
      documentVersionId: version.id,
      actor,
      action: 'SCHEDULE_CANCELLED',
      fromStatus: 'SCHEDULED',
      toStatus: 'DRAFT',
      details: { versionLabel: version.versionLabel },
    });

    return updated;
  }

  static async publishVersion(versionId: string, actor: LegalActor) {
    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const version = await tx.legalDocumentVersion.findUnique({
        where: { id: versionId },
        include: { document: true },
      });
      if (!version) throw new AppError('الإصدار غير موجود', 404);
      if (!canTransitionStatus(version.status, 'PUBLISHED')) {
        throw new AppError('لا يمكن إعادة نشر إصدار منشور أو مؤرشف.', 409, 'INVALID_STATUS_TRANSITION');
      }

      // Archive previously published version(s) for this document (never deleted!)
      const prevPublished = await tx.legalDocumentVersion.findMany({
        where: {
          documentId: version.documentId,
          status: 'PUBLISHED',
          id: { not: version.id },
        },
        select: { id: true, versionLabel: true },
      });

      if (prevPublished.length > 0) {
        await tx.legalDocumentVersion.updateMany({
          where: { id: { in: prevPublished.map((p) => p.id) } },
          data: { status: 'ARCHIVED', archivedAt: now },
        });
      }

      const published = await tx.legalDocumentVersion.update({
        where: { id: version.id },
        data: {
          status: 'PUBLISHED',
          publishedAt: now,
          effectiveAt: version.effectiveAt || now,
          scheduledPublishAt: null,
          publishedById: actor.id,
        },
      });

      await tx.legalDocument.update({
        where: { id: version.documentId },
        data: { currentPublishedVersionId: published.id },
      });

      return { version, published, prevPublished };
    });

    await this.invalidateCache(result.version.document.audience, result.version.document.type);

    await this.writeAudit({
      documentId: result.version.documentId,
      documentVersionId: result.published.id,
      actor,
      action: 'PUBLISHED',
      fromStatus: result.version.status,
      toStatus: 'PUBLISHED',
      details: {
        versionLabel: result.published.versionLabel,
        archivedPrevious: result.prevPublished.map((p) => p.versionLabel),
        requiresReacceptance: result.published.requiresReacceptance,
      },
    });

    // Notify connected clients to refresh cached legal docs
    try {
      SocketService.get()?.emitGlobal('legal:document_updated', {
        audience: result.version.document.audience,
        type: result.version.document.type,
        versionId: result.published.id,
        versionLabel: result.published.versionLabel,
        requiresReacceptance: result.published.requiresReacceptance,
      });
    } catch (_) {}

    return result.published;
  }

  /**
   * Rollback never mutates history: it creates a NEW immutable version copying content
   * from an older version and optionally keeps it as DRAFT (default safe) or publishes it.
   */
  static async adminRollbackToVersion(
    targetVersionId: string,
    options: { publishImmediately?: boolean; changeNote?: string },
    actor: LegalActor
  ) {
    const source = await prisma.legalDocumentVersion.findUnique({
      where: { id: targetVersionId },
      include: {
        document: {
          include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
        },
      },
    });
    if (!source) throw new AppError('الإصدار المرجعي غير موجود', 404);

    const nextNum = (source.document.versions[0]?.versionNumber || 0) + 1;
    const newDraft = await prisma.legalDocumentVersion.create({
      data: {
        documentId: source.documentId,
        versionNumber: nextNum,
        versionLabel: `${nextNum}.0`,
        status: 'DRAFT',
        titleAr: source.titleAr,
        titleEn: source.titleEn,
        summaryAr: source.summaryAr,
        summaryEn: source.summaryEn,
        contentHtmlAr: source.contentHtmlAr,
        contentHtmlEn: source.contentHtmlEn,
        structuredJsonAr: source.structuredJsonAr,
        structuredJsonEn: source.structuredJsonEn,
        schemaVersion: source.schemaVersion || 1,
        effectiveAt: new Date(),
        requiresReacceptance: source.requiresReacceptance,
        changeNote:
          options.changeNote?.trim() ||
          `Rollback created from version ${source.versionLabel}`,
        rolledBackFromVersionId: source.id,
        createdById: actor.id,
      },
    });

    await this.writeAudit({
      documentId: source.documentId,
      documentVersionId: newDraft.id,
      actor,
      action: 'ROLLBACK_CREATED',
      toStatus: 'DRAFT',
      details: {
        rolledBackFromVersionId: source.id,
        rolledBackFromLabel: source.versionLabel,
        newVersionLabel: newDraft.versionLabel,
      },
    });

    if (options.publishImmediately) {
      return this.publishVersion(newDraft.id, actor);
    }
    return newDraft;
  }

  /**
   * Executed periodically by LegalPublishScheduler to publish scheduled versions whose time has arrived.
   */
  static async reconcileScheduledPublications(now = new Date()): Promise<{ publishedCount: number; publishedIds: string[] }> {
    let dueVersions: { id: string }[] = [];
    try {
      dueVersions = await prisma.legalDocumentVersion.findMany({
        where: {
          status: 'SCHEDULED',
          scheduledPublishAt: { lte: now },
        },
        select: { id: true },
        orderBy: { scheduledPublishAt: 'asc' },
      });
    } catch (err) {
      if (this.isMissingTableError(err)) return { publishedCount: 0, publishedIds: [] };
      throw err;
    }

    const publishedIds: string[] = [];
    for (const v of dueVersions) {
      try {
        await this.publishVersion(v.id, { id: 'system-scheduler', email: 'scheduler@souqnaa.internal' });
        publishedIds.push(v.id);
      } catch (err: any) {
        console.warn(`[LegalService] Failed scheduled publish for version ${v.id}:`, err?.message);
      }
    }
    return { publishedCount: publishedIds.length, publishedIds };
  }

  static async adminGetAuditLogs(documentId?: string, limit = 50, offset = 0) {
    const where = documentId ? { documentId } : {};
    const [total, logs] = await Promise.all([
      prisma.legalDocumentAuditLog.count({ where }),
      prisma.legalDocumentAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: offset,
        take: Math.min(limit, 200),
        include: {
          document: { select: { audience: true, type: true, slug: true } },
          documentVersion: { select: { versionLabel: true, versionNumber: true, status: true } },
        },
      }),
    ]);
    return { total, logs };
  }
}

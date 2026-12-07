import fs from 'fs';
import path from 'path';
import {
  Prisma,
  SellerStatus,
  VerificationDocumentType,
  VerificationItemStatus,
} from '@prisma/client';
import { prisma } from '../../database/prisma';
import { config } from '../../config';
import { AppError } from '../../middleware/error.middleware';
import { storageService } from '../../services/storage/storage.service';
import { ImageProcessorService } from '../../services/storage/image-processor.service';
import { isSellerVerificationObjectOwnedBy } from '../../utils/storage-access.util';
import { buildShortLivedBackendStorageUrl } from '../../utils/storage-signer.util';
import { SocketService } from '../../services/websocket/socket.service';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { notificationDispatcher } from '../notifications/services/notification-dispatcher';
import { AdminNotificationRouterService } from '../notifications/services/admin-notification-router.service';
import { NotificationCategory, NotificationPriority } from '../notifications/notification.types';
import {
  ALL_VERIFICATION_DOCUMENT_TYPES,
  PREDEFINED_REJECTION_REASONS,
  VERIFICATION_DOCUMENT_DEFINITIONS,
  getDocumentDefinition,
  getStatusTitle,
  isBusinessLicenseRequired,
  validateRejectionFeedback,
} from './seller-verification.constants';

type TxClient = Prisma.TransactionClient;

const EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

export interface VerificationHistoryEntryDto {
  id: string;
  documentType: VerificationDocumentType | null;
  action: string;
  previousStatus: string | null;
  newStatus: string;
  previousFileUrl: string | null;
  previousSignedUrl: string | null;
  newFileUrl: string | null;
  newSignedUrl: string | null;
  rejectionReasonCode: string | null;
  rejectionReason: string | null;
  correctiveInstructions: string | null;
  reviewNotes: string | null;
  actorId: string;
  actorRole: string;
  resubmissionEligible: boolean | null;
  createdAt: string;
}

export interface VerificationDocumentItemDto {
  id: string;
  documentType: VerificationDocumentType;
  titleAr: string;
  titleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  kind: 'FILE' | 'METADATA';
  isRequired: boolean;
  applicable: boolean;
  status: VerificationItemStatus;
  statusLabelAr: string;
  statusLabelEn: string;
  fileUrl: string | null;
  signedUrl: string | null;
  signedUrlExpiresAt: string | null;
  mimeType: string | null;
  fileSize: number | null;
  rejectionReasonCode: string | null;
  rejectionReason: string | null;
  correctiveInstructions: string | null;
  previousRejectionReasonCode: string | null;
  previousRejectionReason: string | null;
  previousCorrectiveInstructions: string | null;
  reviewNotes: string | null;
  reviewedByAdminId: string | null;
  reviewedAt: string | null;
  resubmissionEligible: boolean;
  reverificationRequired: boolean;
  canReplace: boolean;
  isLockedApproved: boolean;
  submissionCount: number;
  version: number;
  submittedAt: string | null;
  resubmittedAt: string | null;
  history: VerificationHistoryEntryDto[];
}

export interface VerificationSummaryDto {
  overallState: 'APPROVED' | 'ACTION_REQUIRED' | 'RESUBMITTED' | 'UNDER_REVIEW';
  totalItems: number;
  mandatoryCount: number;
  approvedCount: number;
  mandatoryApprovedCount: number;
  rejectedCount: number;
  resubmittedCount: number;
  pendingCount: number;
  canApproveApplication: boolean;
  blockingReasons: Array<{
    documentType: VerificationDocumentType;
    status: VerificationItemStatus | 'MISSING';
    reasonAr: string;
    reasonEn: string;
  }>;
}

export interface PostCommitNotificationTask {
  notificationId?: string;
  adminAlert?: {
    eventType: string;
    sellerId: string;
    storeName: string;
    sellerName: string;
    titleAr: string;
    titleEn: string;
    messageAr: string;
    messageEn: string;
    documentType?: string;
  };
  socketSellerUserId?: string;
  socketEvents: Array<{
    target: 'USER' | 'ADMINS';
    event: string;
    payload: Record<string, any>;
  }>;
}

export class SellerVerificationService {
  private static instance: SellerVerificationService;

  static get(): SellerVerificationService {
    if (!SellerVerificationService.instance) {
      SellerVerificationService.instance = new SellerVerificationService();
    }
    return SellerVerificationService.instance;
  }

  /**
   * Acquires an exclusive row lock on the Seller record inside an active transaction
   * to prevent concurrent verification state corruption.
   */
  private async lockSellerRowTx(tx: TxClient, sellerId: string): Promise<void> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Seller" WHERE "id" = ${sellerId} FOR UPDATE
    `;
    if (!locked || locked.length === 0) {
      throw new AppError('التاجر غير موجود', 404, 'SELLER_NOT_FOUND');
    }
  }

  /**
   * Resolves normalized storage key if URL points to internal/R2 storage; returns null for invalid/external URLs.
   */
  private extractVerifiedStorageKey(rawUrl: string): string | null {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) return null;

    if (trimmed.includes('..') || trimmed.includes('\\') || /[\x00-\x1f]/.test(trimmed)) {
      return null;
    }

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      try {
        const parsed = new URL(trimmed);
        const p = parsed.pathname.replace(/^\/+/, '');
        const hasInternalPath =
          p.startsWith('api/v1/storage/file/') ||
          p.startsWith('storage/file/') ||
          p.startsWith('seller-verification/') ||
          p.startsWith('documents/');

        if (!hasInternalPath && !parsed.hostname.includes('r2.cloudflarestorage.com') && !parsed.hostname.includes('souqnaa.com')) {
          return null;
        }
      } catch {
        return null;
      }
    }

    const cleanKey = storageService.cleanKey(trimmed);
    if (!cleanKey || cleanKey.startsWith('http://') || cleanKey.startsWith('https://')) {
      return null;
    }
    if (!cleanKey.startsWith('seller-verification/') && !cleanKey.startsWith('documents/')) {
      return null;
    }
    return cleanKey;
  }

  /**
   * Server-side validation of document URL/file type, size, image dimensions, and seller ownership.
   */
  private async validateSubmittedDocumentAsset(params: {
    documentType: VerificationDocumentType;
    fileUrl: string;
    sellerUserId: string;
    knownSellerUrls: ReadonlyArray<string | null | undefined>;
    mimeType?: string | null;
    fileSize?: number | null;
  }): Promise<{
    normalizedUrl: string;
    storageKey: string;
    mimeType: string;
    fileSize: number | null;
    checksum: string | null;
  }> {
    const def = getDocumentDefinition(params.documentType);
    if (def.kind !== 'FILE') {
      throw new AppError('هذا البند ليس ملفاً مرفقاً', 400, 'NOT_A_FILE_DOCUMENT');
    }

    const rawUrl = typeof params.fileUrl === 'string' ? params.fileUrl.trim() : '';
    if (!rawUrl) {
      throw new AppError('رابط المستند مطلوب', 400, 'INVALID_DOCUMENT_URL');
    }

    const storageKey = this.extractVerifiedStorageKey(rawUrl);
    if (!storageKey) {
      throw new AppError(
        'مسار المستند غير موثوق أو خارج التخزين الآمن للمنصة',
        400,
        'UNTRUSTED_DOCUMENT_STORAGE_PATH'
      );
    }

    const isOwned = isSellerVerificationObjectOwnedBy(
      params.sellerUserId,
      storageKey,
      params.knownSellerUrls
    );
    if (!isOwned) {
      throw new AppError(
        'غير مصرح بالإشارة إلى هذا المستند',
        403,
        'UNAUTHORIZED_DOCUMENT_REFERENCE'
      );
    }

    const allowedMimes = def.allowedMimeTypes || ['image/jpeg', 'image/png', 'image/webp'];
    const ext = path.extname(storageKey).toLowerCase();
    const extMime = ext ? EXT_TO_MIME[ext] : undefined;

    if (ext && !extMime) {
      throw new AppError(
        `صيغة الملف (${ext}) غير مدعومة لهذا المستند`,
        400,
        'INVALID_DOCUMENT_FILE_TYPE'
      );
    }
    if (extMime && !allowedMimes.includes(extMime)) {
      throw new AppError(
        `نوع الملف (${extMime}) غير مسموح لمستند ${def.titleAr}`,
        400,
        'INVALID_DOCUMENT_FILE_TYPE'
      );
    }

    let resolvedMime = (params.mimeType || '').trim().toLowerCase() || extMime || 'image/jpeg';
    if (!allowedMimes.includes(resolvedMime)) {
      throw new AppError(
        `نوع MIME (${resolvedMime}) غير مسموح لهذا المستند`,
        400,
        'INVALID_DOCUMENT_FILE_TYPE'
      );
    }
    if (extMime && resolvedMime !== extMime) {
      throw new AppError(
        'نوع الملف لا يطابق امتداد الملف المرفوع',
        400,
        'MIME_EXTENSION_MISMATCH'
      );
    }

    const maxBytes = def.maxFileSizeBytes || 10 * 1024 * 1024;
    let resolvedSize: number | null =
      params.fileSize !== undefined && params.fileSize !== null
        ? Number(params.fileSize)
        : null;

    if (resolvedSize !== null) {
      if (!Number.isFinite(resolvedSize) || resolvedSize <= 0) {
        throw new AppError('حجم ملف المستند غير صالح أو فارغ', 400, 'INVALID_DOCUMENT_FILE_SIZE');
      }
      if (resolvedSize > maxBytes) {
        throw new AppError(
          `حجم المستند يتجاوز الحد الأقصى المسموح (${Math.round(maxBytes / (1024 * 1024))} ميجابايت)`,
          400,
          'DOCUMENT_FILE_TOO_LARGE'
        );
      }
    }

    let checksum: string | null = null;
    const localPath = path.resolve(process.cwd(), config.storage.uploadDir, storageKey);
    if (fs.existsSync(localPath)) {
      const buf = fs.readFileSync(localPath);
      if (buf.length === 0) {
        throw new AppError('ملف المستند المرفوع فارغ', 400, 'EMPTY_DOCUMENT_FILE');
      }
      if (buf.length > maxBytes) {
        throw new AppError(
          `حجم المستند يتجاوز الحد الأقصى المسموح (${Math.round(maxBytes / (1024 * 1024))} ميجابايت)`,
          400,
          'DOCUMENT_FILE_TOO_LARGE'
        );
      }
      const meta = await ImageProcessorService.inspectImage(buf);
      if (!allowedMimes.includes(meta.mimeType)) {
        throw new AppError(
          `محتوى الملف الفعلي (${meta.mimeType}) غير مسموح لمستند ${def.titleAr}`,
          400,
          'INVALID_DOCUMENT_FILE_TYPE'
        );
      }
      if (
        meta.mimeType.startsWith('image/') &&
        (meta.width < (def.minWidthPx || 100) || meta.height < (def.minHeightPx || 100))
      ) {
        throw new AppError(
          `دقة الصورة منخفضة جداً (${meta.width}x${meta.height}). الحد الأدنى المطلوب ${def.minWidthPx || 100}x${def.minHeightPx || 100} بكسل`,
          400,
          'IMAGE_RESOLUTION_TOO_LOW'
        );
      }
      resolvedMime = meta.mimeType;
      resolvedSize = meta.size;
      checksum = meta.sha256;
    }

    const normalizedUrl = storageService.getPublicUrl(storageKey);

    return {
      normalizedUrl,
      storageKey,
      mimeType: resolvedMime,
      fileSize: resolvedSize,
      checksum,
    };
  }

  /**
   * Generates a short-lived signed access URL for an authorized viewer (owner seller or permitted admin).
   */
  private buildSignedUrlForActor(
    rawUrlOrKey: string | null | undefined,
    actorUserId: string,
    baseUrl?: string
  ): { signedUrl: string | null; expiresAt: string | null; storageKey: string | null } {
    if (!rawUrlOrKey || !rawUrlOrKey.trim()) {
      return { signedUrl: null, expiresAt: null, storageKey: null };
    }
    const cleanKey = storageService.cleanKey(rawUrlOrKey);
    if (!cleanKey || cleanKey.startsWith('http://') || cleanKey.startsWith('https://')) {
      return { signedUrl: null, expiresAt: null, storageKey: null };
    }
    const signed = buildShortLivedBackendStorageUrl({
      key: cleanKey,
      uid: actorUserId,
      expiresInSeconds: 300,
      baseUrl,
    });
    return {
      signedUrl: signed.signedUrl,
      expiresAt: signed.expiresAt,
      storageKey: cleanKey,
    };
  }

  /**
   * Lazily and idempotently materializes document-level rows from legacy Seller/Store/Wallet fields.
   * Preserves all existing document rows untouched for backward compatibility.
   */
  async ensureVerificationDocumentsTx(tx: TxClient, sellerId: string) {
    const seller = await tx.seller.findUnique({
      where: { id: sellerId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            phone: true,
            firstName: true,
            lastName: true,
            avatar: true,
            isVerified: true,
            role: true,
            isActive: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        stores: {
          include: {
            addresses: {
              include: { city: true, district: true },
            },
          },
        },
        savedWallets: true,
        verificationDocuments: true,
      },
    });

    if (!seller) {
      throw new AppError('التاجر غير موجود', 404, 'SELLER_NOT_FOUND');
    }

    const existingTypes = new Set(
      seller.verificationDocuments.map((d) => d.documentType)
    );
    const store = seller.stores?.[0];
    const hasStoreInfo = Boolean(
      store?.name?.trim() ||
        seller.idNumber?.trim() ||
        seller.crNumber?.trim() ||
        seller.businessType?.trim()
    );
    const hasBankPayment = (seller.savedWallets?.length || 0) > 0;
    const isSellerActive = seller.status === SellerStatus.ACTIVE;

    const toCreate: Prisma.SellerVerificationDocumentCreateManyInput[] = [];

    for (const docType of ALL_VERIFICATION_DOCUMENT_TYPES) {
      if (existingTypes.has(docType)) continue;

      const def = VERIFICATION_DOCUMENT_DEFINITIONS[docType];
      const legacyUrl = def.sellerField ? (seller as any)[def.sellerField] || null : null;
      const cleanKey = legacyUrl ? storageService.cleanKey(legacyUrl) : null;

      let hasSubmission = false;
      if (def.kind === 'FILE') {
        hasSubmission = Boolean(legacyUrl);
      } else if (docType === 'STORE_INFO') {
        hasSubmission = hasStoreInfo;
      } else if (docType === 'BANK_PAYMENT') {
        hasSubmission = hasBankPayment;
      }

      const initialStatus: VerificationItemStatus =
        isSellerActive && hasSubmission
          ? VerificationItemStatus.APPROVED
          : VerificationItemStatus.PENDING;

      toCreate.push({
        sellerId: seller.id,
        documentType: docType,
        status: initialStatus,
        fileUrl: legacyUrl,
        storageKey: cleanKey,
        resubmissionEligible: initialStatus !== VerificationItemStatus.APPROVED,
        reverificationRequired: false,
        submissionCount: hasSubmission ? 1 : 0,
        submittedAt: hasSubmission ? seller.createdAt : null,
        reviewedAt: initialStatus === VerificationItemStatus.APPROVED ? seller.verifiedAt || seller.updatedAt : null,
      });
    }

    if (toCreate.length > 0) {
      await tx.sellerVerificationDocument.createMany({
        data: toCreate,
        skipDuplicates: true,
      });
      const refreshed = await tx.seller.findUnique({
        where: { id: sellerId },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              phone: true,
              firstName: true,
              lastName: true,
              avatar: true,
              isVerified: true,
              role: true,
              isActive: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          stores: {
            include: {
              addresses: {
                include: { city: true, district: true },
              },
            },
          },
          savedWallets: true,
          verificationDocuments: true,
        },
      });
      return refreshed!;
    }

    return seller;
  }

  /**
   * Computes structured verification item DTOs + summary metrics for seller and admin views.
   */
  private buildVerificationPayload(params: {
    seller: any;
    historyRows: any[];
    actorUserId: string;
    baseUrl?: string;
  }): {
    documents: VerificationDocumentItemDto[];
    summary: VerificationSummaryDto;
    history: VerificationHistoryEntryDto[];
  } {
    const { seller, historyRows, actorUserId, baseUrl } = params;
    const licenseRequired = isBusinessLicenseRequired(seller.businessType);
    const hasBankConfigured = (seller.savedWallets?.length || 0) > 0;
    const docByType = new Map<VerificationDocumentType, any>();
    for (const row of seller.verificationDocuments || []) {
      docByType.set(row.documentType, row);
    }

    const mappedHistory: VerificationHistoryEntryDto[] = (historyRows || []).map((h) => {
      const prevSigned = this.buildSignedUrlForActor(h.previousFileUrl, actorUserId, baseUrl);
      const newSigned = this.buildSignedUrlForActor(h.newFileUrl, actorUserId, baseUrl);
      return {
        id: h.id,
        documentType: h.documentType || null,
        action: h.action,
        previousStatus: h.previousStatus || null,
        newStatus: h.newStatus,
        previousFileUrl: h.previousFileUrl || null,
        previousSignedUrl: prevSigned.signedUrl,
        newFileUrl: h.newFileUrl || null,
        newSignedUrl: newSigned.signedUrl,
        rejectionReasonCode: h.rejectionReasonCode || null,
        rejectionReason: h.rejectionReason || null,
        correctiveInstructions: h.correctiveInstructions || null,
        reviewNotes: h.reviewNotes || null,
        actorId: h.actorId,
        actorRole: h.actorRole,
        resubmissionEligible: h.resubmissionEligible ?? null,
        createdAt:
          h.createdAt instanceof Date ? h.createdAt.toISOString() : String(h.createdAt),
      };
    });

    const historyByDocType = new Map<VerificationDocumentType, VerificationHistoryEntryDto[]>();
    for (const h of mappedHistory) {
      if (!h.documentType) continue;
      const arr = historyByDocType.get(h.documentType) || [];
      arr.push(h);
      historyByDocType.set(h.documentType, arr);
    }

    const blockingReasons: VerificationSummaryDto['blockingReasons'] = [];
    let approvedCount = 0;
    let mandatoryCount = 0;
    let mandatoryApprovedCount = 0;
    let rejectedCount = 0;
    let resubmittedCount = 0;
    let pendingCount = 0;

    const documents: VerificationDocumentItemDto[] = ALL_VERIFICATION_DOCUMENT_TYPES.map(
      (docType) => {
        const def = VERIFICATION_DOCUMENT_DEFINITIONS[docType];
        const row = docByType.get(docType);
        const docHistory = historyByDocType.get(docType) || [];
        const latestRejectedHistory = docHistory.find(
          (h) =>
            h.action === 'DOCUMENT_REJECTED' ||
            h.action === 'REVERIFICATION_REQUESTED' ||
            Boolean(h.rejectionReason)
        );

        let isRequired = false;
        let applicable = true;
        if (
          docType === 'ID_FRONT' ||
          docType === 'ID_BACK' ||
          docType === 'SELFIE' ||
          docType === 'STORE_INFO'
        ) {
          isRequired = true;
        } else if (docType === 'BUSINESS_LICENSE') {
          isRequired = licenseRequired;
          applicable = licenseRequired || Boolean(row?.fileUrl || seller.businessDocUrl);
        } else if (docType === 'BANK_PAYMENT') {
          isRequired = false;
          applicable = hasBankConfigured || Boolean(row && (row.submissionCount > 0 || row.status !== 'PENDING'));
        }

        const legacyUrl = def.sellerField ? (seller as any)[def.sellerField] || null : null;
        const effectiveUrl = row?.fileUrl || legacyUrl || null;
        const status: VerificationItemStatus =
          row?.status || VerificationItemStatus.PENDING;
        const reverificationRequired = Boolean(row?.reverificationRequired);
        const resubmissionEligible =
          row?.resubmissionEligible !== undefined ? Boolean(row.resubmissionEligible) : true;
        const isLockedApproved =
          status === VerificationItemStatus.APPROVED && !reverificationRequired;
        const canReplace = !isLockedApproved && resubmissionEligible;

        const signed = this.buildSignedUrlForActor(effectiveUrl, actorUserId, baseUrl);

        if (applicable) {
          if (status === VerificationItemStatus.APPROVED) approvedCount++;
          else if (status === VerificationItemStatus.REJECTED) rejectedCount++;
          else if (status === VerificationItemStatus.RESUBMITTED) resubmittedCount++;
          else pendingCount++;
        }

        if (isRequired) {
          mandatoryCount++;
          const hasContent =
            def.kind === 'FILE'
              ? Boolean(effectiveUrl)
              : docType === 'STORE_INFO'
              ? Boolean(seller.stores?.[0]?.name || seller.idNumber || seller.crNumber)
              : true;

          if (status === VerificationItemStatus.APPROVED && hasContent && !reverificationRequired) {
            mandatoryApprovedCount++;
          } else {
            blockingReasons.push({
              documentType: docType,
              status: hasContent ? status : 'MISSING',
              reasonAr: !hasContent
                ? `${def.titleAr} غير مرفق بعد`
                : status === VerificationItemStatus.REJECTED
                ? `${def.titleAr} مرفوض وبانتظار التصحيح`
                : status === VerificationItemStatus.RESUBMITTED
                ? `${def.titleAr} أُعيد إرساله وبانتظار المراجعة`
                : `${def.titleAr} بانتظار المراجعة والاعتماد`,
              reasonEn: !hasContent
                ? `${def.titleEn} has not been submitted yet`
                : status === VerificationItemStatus.REJECTED
                ? `${def.titleEn} is rejected and awaiting correction`
                : status === VerificationItemStatus.RESUBMITTED
                ? `${def.titleEn} was resubmitted and awaits review`
                : `${def.titleEn} is pending approval`,
            });
          }
        } else if (
          applicable &&
          (status === VerificationItemStatus.REJECTED || reverificationRequired)
        ) {
          // Even an optional submitted item that is explicitly rejected blocks blind approval until resolved
          blockingReasons.push({
            documentType: docType,
            status,
            reasonAr: `${def.titleAr} مرفوض حالياً وبانتظار المعالجة`,
            reasonEn: `${def.titleEn} is currently rejected and must be resolved`,
          });
        }

        return {
          id: row?.id || `${seller.id}:${docType}`,
          documentType: docType,
          titleAr: def.titleAr,
          titleEn: def.titleEn,
          descriptionAr: def.descriptionAr,
          descriptionEn: def.descriptionEn,
          kind: def.kind,
          isRequired,
          applicable,
          status,
          statusLabelAr: getStatusTitle(status, 'ar'),
          statusLabelEn: getStatusTitle(status, 'en'),
          fileUrl: effectiveUrl,
          signedUrl: signed.signedUrl,
          signedUrlExpiresAt: signed.expiresAt,
          mimeType: row?.mimeType || null,
          fileSize: row?.fileSize ?? null,
          rejectionReasonCode: row?.rejectionReasonCode || null,
          rejectionReason: row?.rejectionReason || null,
          correctiveInstructions: row?.correctiveInstructions || null,
          previousRejectionReasonCode: latestRejectedHistory?.rejectionReasonCode || null,
          previousRejectionReason: latestRejectedHistory?.rejectionReason || null,
          previousCorrectiveInstructions:
            latestRejectedHistory?.correctiveInstructions || null,
          reviewNotes: row?.reviewNotes || null,
          reviewedByAdminId: row?.reviewedByAdminId || null,
          reviewedAt: row?.reviewedAt ? new Date(row.reviewedAt).toISOString() : null,
          resubmissionEligible,
          reverificationRequired,
          canReplace,
          isLockedApproved,
          submissionCount: row?.submissionCount ?? (effectiveUrl ? 1 : 0),
          version: row?.version ?? 1,
          submittedAt: row?.submittedAt ? new Date(row.submittedAt).toISOString() : null,
          resubmittedAt: row?.resubmittedAt
            ? new Date(row.resubmittedAt).toISOString()
            : null,
          history: docHistory,
        };
      }
    );

    let overallState: VerificationSummaryDto['overallState'] = 'UNDER_REVIEW';
    if (seller.status === SellerStatus.ACTIVE && rejectedCount === 0 && blockingReasons.length === 0) {
      overallState = 'APPROVED';
    } else if (seller.status === SellerStatus.REJECTED || rejectedCount > 0) {
      overallState = 'ACTION_REQUIRED';
    } else if (resubmittedCount > 0) {
      overallState = 'RESUBMITTED';
    }

    return {
      documents,
      summary: {
        overallState,
        totalItems: documents.filter((d) => d.applicable).length,
        mandatoryCount,
        approvedCount,
        mandatoryApprovedCount,
        rejectedCount,
        resubmittedCount,
        pendingCount,
        canApproveApplication: blockingReasons.length === 0,
        blockingReasons,
      },
      history: mappedHistory,
    };
  }

  /**
   * Returns seller-facing verification overview with document-level status, reasons,
   * corrective instructions, signed access URLs, and history.
   */
  async getSellerVerificationView(sellerId: string, actorUserId: string, baseUrl?: string) {
    const seller = await prisma.$transaction((tx) =>
      this.ensureVerificationDocumentsTx(tx, sellerId)
    );

    const historyRows = await prisma.sellerVerificationHistory.findMany({
      where: { sellerId: seller.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const store = seller.stores?.[0] || null;
    const addr = store?.addresses?.[0] || null;
    const addressStr = addr
      ? [
          (addr.city as any)?.nameAr || (addr.city as any)?.name,
          (addr.district as any)?.nameAr || (addr.district as any)?.name,
          addr.street,
        ]
          .filter(Boolean)
          .join(' - ')
      : '';

    const sellerFullName = `${seller.user?.firstName || ''} ${seller.user?.lastName || ''}`.trim();
    const { documents, summary, history } = this.buildVerificationPayload({
      seller,
      historyRows,
      actorUserId,
      baseUrl,
    });

    const byType = new Map(documents.map((d) => [d.documentType, d]));

    return {
      sellerId: seller.id,
      status: seller.status,
      sellerName: sellerFullName,
      storeName: store?.name || '',
      phone: seller.user?.phone || '',
      email: seller.user?.email || '',
      address: addressStr,
      crNumber: seller.crNumber,
      taxNumber: seller.taxNumber,
      businessType: seller.businessType || 'FREELANCE',
      idNumber: seller.idNumber,
      idFrontUrl: seller.idFrontUrl,
      idFrontSignedUrl: byType.get('ID_FRONT')?.signedUrl || null,
      idBackUrl: seller.idBackUrl,
      idBackSignedUrl: byType.get('ID_BACK')?.signedUrl || null,
      idSelfieUrl: seller.idSelfieUrl,
      idSelfieSignedUrl: byType.get('SELFIE')?.signedUrl || null,
      businessDocUrl: seller.businessDocUrl,
      businessDocSignedUrl: byType.get('BUSINESS_LICENSE')?.signedUrl || null,
      isOnboarded: seller.isOnboarded ?? false,
      verificationNotes: seller.verificationNotes,
      rejectionReason: seller.rejectionReason,
      rejectionReasonCode: seller.rejectionReasonCode,
      correctiveInstructions: seller.correctiveInstructions,
      resubmissionEligible: seller.resubmissionEligible,
      lastReviewedByAdminId: seller.lastReviewedByAdminId,
      lastReviewedAt: seller.lastReviewedAt,
      verificationVersion: seller.verificationVersion,
      verifiedAt: seller.verifiedAt,
      documents,
      verificationSummary: summary,
      history,
      predefinedRejectionReasons: PREDEFINED_REJECTION_REASONS,
    };
  }

  /**
   * Returns admin-facing detailed seller inspection payload including documents,
   * signed viewing URLs, summary guards, history, and predefined rejection reasons.
   */
  async getAdminSellerDetail(sellerId: string, adminUserId: string, baseUrl?: string) {
    const seller = await prisma.$transaction((tx) =>
      this.ensureVerificationDocumentsTx(tx, sellerId)
    );

    const [fullSeller, historyRows] = await Promise.all([
      prisma.seller.findUnique({
        where: { id: seller.id },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              phone: true,
              firstName: true,
              lastName: true,
              avatar: true,
              isVerified: true,
              role: true,
              isActive: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          stores: {
            include: {
              addresses: { include: { city: true, district: true } },
              _count: { select: { products: true } },
            },
          },
          balance: { include: { transactions: { take: 10, orderBy: { createdAt: 'desc' } } } },
          withdrawals: { take: 5, orderBy: { createdAt: 'desc' } },
          savedWallets: true,
          verificationDocuments: true,
        },
      }),
      prisma.sellerVerificationHistory.findMany({
        where: { sellerId: seller.id },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);

    if (!fullSeller) {
      throw new AppError('التاجر غير موجود', 404, 'SELLER_NOT_FOUND');
    }

    const { documents, summary, history } = this.buildVerificationPayload({
      seller: fullSeller,
      historyRows,
      actorUserId: adminUserId,
      baseUrl,
    });
    const byType = new Map(documents.map((d) => [d.documentType, d]));

    return {
      ...fullSeller,
      idFrontSignedUrl: byType.get('ID_FRONT')?.signedUrl || null,
      idBackSignedUrl: byType.get('ID_BACK')?.signedUrl || null,
      idSelfieSignedUrl: byType.get('SELFIE')?.signedUrl || null,
      businessDocSignedUrl: byType.get('BUSINESS_LICENSE')?.signedUrl || null,
      documents,
      verificationSummary: summary,
      verificationHistory: history,
      predefinedRejectionReasons: PREDEFINED_REJECTION_REASONS,
    };
  }

  /**
   * Returns a fresh short-lived signed URL for a specific seller document.
   */
  async getSignedDocumentUrl(params: {
    sellerId: string;
    documentType: string;
    actorUserId: string;
    actorRole: string;
    baseUrl?: string;
  }) {
    const def = getDocumentDefinition(params.documentType);
    if (def.kind !== 'FILE') {
      throw new AppError('هذا البند ليس مستنداً قابلاً للعرض كملف', 400, 'NOT_A_FILE_DOCUMENT');
    }

    const seller = await prisma.$transaction((tx) =>
      this.ensureVerificationDocumentsTx(tx, params.sellerId)
    );

    if (
      params.actorRole !== 'ADMIN' &&
      params.actorRole !== 'SUPER_ADMIN' &&
      seller.userId !== params.actorUserId
    ) {
      throw new AppError('غير مصرح لك بالوصول إلى هذا المستند', 403, 'FORBIDDEN_DOCUMENT_ACCESS');
    }

    const docRow = seller.verificationDocuments.find(
      (d) => d.documentType === def.documentType
    );
    const rawUrl = docRow?.fileUrl || (def.sellerField ? (seller as any)[def.sellerField] : null);
    if (!rawUrl) {
      throw new AppError('لم يتم رفع هذا المستند بعد', 404, 'DOCUMENT_NOT_UPLOADED');
    }

    const cleanKey = storageService.cleanKey(rawUrl);
    if (!cleanKey) {
      throw new AppError('تعذر استخراج مسار المستند', 400, 'INVALID_DOCUMENT_KEY');
    }

    const signed = buildShortLivedBackendStorageUrl({
      key: cleanKey,
      uid: params.actorUserId,
      expiresInSeconds: 300,
      baseUrl: params.baseUrl,
    });

    return {
      sellerId: seller.id,
      documentType: def.documentType,
      signedUrl: signed.signedUrl,
      accessUrl: signed.signedUrl,
      expiresIn: signed.expiresIn,
      expiresAt: signed.expiresAt,
      mimeType: docRow?.mimeType || null,
    };
  }

  /**
   * Executes post-commit notification delivery (outbox) and scoped real-time socket broadcasts
   * cleanly in try/catch so delivery problems never invalidate persisted verification state.
   */
  private async runPostCommitEffects(task: PostCommitNotificationTask): Promise<void> {
    if (task.notificationId) {
      try {
        await notificationDispatcher.processQueuedNotificationWithResult(task.notificationId);
      } catch (err) {
        console.error(
          `[SellerVerificationService] Outbox push dispatch deferred for notification=${task.notificationId}:`,
          err
        );
      }
    }

    if (task.adminAlert) {
      const a = task.adminAlert;
      try {
        await AdminNotificationRouterService.get().routeAndDispatch({
          eventType: a.eventType,
          category: NotificationCategory.SELLER,
          priority: NotificationPriority.HIGH,
          titleAr: a.titleAr,
          titleEn: a.titleEn,
          messageAr: a.messageAr,
          messageEn: a.messageEn,
          referenceId: a.sellerId,
          requiredPermission: 'sellers:approve',
          data: {
            sellerId: a.sellerId,
            storeName: a.storeName,
            sellerName: a.sellerName,
            documentType: a.documentType,
            route: `/admin/sellers?sellerId=${encodeURIComponent(a.sellerId)}`,
          },
        });
      } catch (err) {
        console.error('[SellerVerificationService] Failed to notify admins:', err);
      }
    }

    const socket = SocketService.get();
    if (socket) {
      for (const sEvt of task.socketEvents) {
        try {
          if (sEvt.target === 'USER' && task.socketSellerUserId) {
            socket.emitToUser(task.socketSellerUserId, sEvt.event, sEvt.payload);
          } else if (sEvt.target === 'ADMINS') {
            void socket.emitToAdminsWithPermission('sellers:view', sEvt.event, sEvt.payload);
          }
        } catch (_) {}
      }
    }
  }

  /**
   * Admin reviews an individual verification item: APPROVE, REJECT, or REQUEST_REVERIFICATION.
   * Requires meaningful rejection reason + corrective instructions on reject/reverification.
   */
  async reviewDocument(params: {
    sellerId: string;
    documentType: string;
    decision: 'APPROVE' | 'REJECT' | 'REQUEST_REVERIFICATION';
    adminUserId: string;
    reasonCode?: string;
    reason?: string;
    correctiveInstructions?: string;
    notes?: string;
    resubmissionEligible?: boolean;
    expectedVersion?: number;
    expectedDocumentVersion?: number;
    operationId?: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }) {
    const def = getDocumentDefinition(params.documentType);

    const feedback =
      params.decision === 'REJECT' || params.decision === 'REQUEST_REVERIFICATION'
        ? validateRejectionFeedback({
            reasonCode: params.reasonCode,
            reason: params.reason,
            correctiveInstructions: params.correctiveInstructions,
          })
        : null;

    const now = new Date();
    const res = await prisma.$transaction(async (tx) => {
      await this.lockSellerRowTx(tx, params.sellerId);
      const seller = await this.ensureVerificationDocumentsTx(tx, params.sellerId);

      if (
        params.expectedVersion !== undefined &&
        seller.verificationVersion !== params.expectedVersion
      ) {
        throw new AppError(
          'تم تحديث حالة التوثيق بواسطة مشرف آخر أو من التاجر. يرجى تحديث الصفحة والمحاولة مجدداً',
          409,
          'CONCURRENT_VERIFICATION_CONFLICT'
        );
      }

      const docRow = seller.verificationDocuments.find(
        (d) => d.documentType === def.documentType
      );
      if (!docRow) {
        throw new AppError('بند التوثيق غير موجود', 404, 'VERIFICATION_DOCUMENT_NOT_FOUND');
      }

      if (
        params.expectedDocumentVersion !== undefined &&
        docRow.version !== params.expectedDocumentVersion
      ) {
        throw new AppError(
          'تمت مراجعة هذا المستند بالفعل من مشرف آخر. يرجى التحديث',
          409,
          'CONCURRENT_DOCUMENT_REVIEW_CONFLICT'
        );
      }

      const store = seller.stores?.[0];
      const storeName = store?.name || 'متجرك';
      const sellerFullName = `${seller.user?.firstName || ''} ${seller.user?.lastName || ''}`.trim();

      if (params.decision === 'APPROVE') {
        const effectiveFileUrl =
          docRow.fileUrl || (def.sellerField ? (seller as any)[def.sellerField] : null);
        if (def.kind === 'FILE' && !effectiveFileUrl) {
          throw new AppError(
            'لا يمكن اعتماد مستند لم يقم التاجر برفعه بعد',
            400,
            'DOCUMENT_NOT_SUBMITTED'
          );
        }

        const updatedSeller = await tx.seller.update({
          where: { id: seller.id },
          data: {
            lastReviewedByAdminId: params.adminUserId,
            lastReviewedAt: now,
            verificationVersion: { increment: 1 },
          },
        });

        const updatedDoc = await tx.sellerVerificationDocument.update({
          where: { id: docRow.id },
          data: {
            status: VerificationItemStatus.APPROVED,
            fileUrl: effectiveFileUrl || docRow.fileUrl,
            rejectionReasonCode: null,
            rejectionReason: null,
            correctiveInstructions: null,
            reviewNotes: params.notes?.trim() || null,
            reviewedByAdminId: params.adminUserId,
            reviewedAt: now,
            resubmissionEligible: false,
            reverificationRequired: false,
            version: { increment: 1 },
          },
        });

        await tx.sellerVerificationHistory.create({
          data: {
            sellerId: seller.id,
            documentId: docRow.id,
            documentType: def.documentType,
            action: 'DOCUMENT_APPROVED',
            previousStatus: docRow.status,
            newStatus: VerificationItemStatus.APPROVED,
            newFileUrl: updatedDoc.fileUrl,
            reviewNotes: params.notes?.trim() || null,
            actorId: params.adminUserId,
            actorRole: 'ADMIN',
            resubmissionEligible: false,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: params.adminUserId,
            action: 'SELLER_VERIFICATION_DOCUMENT_APPROVED',
            resource: 'seller_verification_documents',
            ipAddress: params.ipAddress || null,
            userAgent: params.userAgent || null,
            details: JSON.stringify({
              sellerId: seller.id,
              documentId: docRow.id,
              documentType: def.documentType,
              notes: params.notes?.trim() || null,
              verificationVersion: updatedSeller.verificationVersion,
            }),
          },
        });

        const notifEvent = NotificationEventFactory.storeVerificationEvent({
          eventType: 'STORE_VERIFICATION_DOCUMENT_APPROVED',
          recipientId: seller.userId,
          sellerId: seller.id,
          storeId: store?.id,
          storeName,
          sellerName: sellerFullName,
          documentType: def.documentType,
          documentNameAr: def.titleAr,
          documentNameEn: def.titleEn,
          notes: params.notes?.trim() || undefined,
          verificationVersion: updatedSeller.verificationVersion,
          operationId: params.operationId,
        });

        const enqueued = await notificationDispatcher.enqueueInTransaction(tx, notifEvent);

        return {
          seller: updatedSeller,
          document: updatedDoc,
          notificationId: enqueued.notificationId,
          deduplicatedNotification: enqueued.deduplicated,
          postCommit: {
            notificationId: enqueued.notificationId,
            socketSellerUserId: seller.userId,
            socketEvents: [
              {
                target: 'USER' as const,
                event: 'seller:verification_document_updated',
                payload: {
                  sellerId: seller.id,
                  documentType: def.documentType,
                  status: VerificationItemStatus.APPROVED,
                  verificationVersion: updatedSeller.verificationVersion,
                },
              },
              {
                target: 'ADMINS' as const,
                event: 'admin:seller_updated',
                payload: {
                  sellerId: seller.id,
                  documentType: def.documentType,
                  documentStatus: VerificationItemStatus.APPROVED,
                  verificationVersion: updatedSeller.verificationVersion,
                },
              },
            ],
          } satisfies PostCommitNotificationTask,
        };
      }

      const isReverification = params.decision === 'REQUEST_REVERIFICATION';
      const resubEligible = params.resubmissionEligible !== false;

      // If seller was previously ACTIVE and an admin rejects or demands reverification of a doc,
      // move store/seller out of ACTIVE/verified state until re-approved.
      const sellerUpdateData: Prisma.SellerUpdateInput = {
        lastReviewedByAdminId: params.adminUserId,
        lastReviewedAt: now,
        verificationVersion: { increment: 1 },
      };
      if (seller.status === SellerStatus.ACTIVE) {
        sellerUpdateData.status = SellerStatus.PENDING_VERIFICATION;
        await tx.store.updateMany({
          where: { sellerId: seller.id },
          data: { isVerified: false },
        });
      }

      const updatedSeller = await tx.seller.update({
        where: { id: seller.id },
        data: sellerUpdateData,
      });

      const updatedDoc = await tx.sellerVerificationDocument.update({
        where: { id: docRow.id },
        data: {
          status: VerificationItemStatus.REJECTED,
          rejectionReasonCode: feedback!.reasonCode,
          rejectionReason: feedback!.reason,
          correctiveInstructions: feedback!.correctiveInstructions,
          reviewNotes: params.notes?.trim() || null,
          reviewedByAdminId: params.adminUserId,
          reviewedAt: now,
          resubmissionEligible: isReverification ? true : resubEligible,
          reverificationRequired: isReverification,
          version: { increment: 1 },
        },
      });

      await tx.sellerVerificationHistory.create({
        data: {
          sellerId: seller.id,
          documentId: docRow.id,
          documentType: def.documentType,
          action: isReverification ? 'REVERIFICATION_REQUESTED' : 'DOCUMENT_REJECTED',
          previousStatus: docRow.status,
          newStatus: VerificationItemStatus.REJECTED,
          previousFileUrl: docRow.fileUrl,
          rejectionReasonCode: feedback!.reasonCode,
          rejectionReason: feedback!.reason,
          correctiveInstructions: feedback!.correctiveInstructions,
          reviewNotes: params.notes?.trim() || null,
          actorId: params.adminUserId,
          actorRole: 'ADMIN',
          resubmissionEligible: updatedDoc.resubmissionEligible,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: params.adminUserId,
          action: isReverification
            ? 'SELLER_VERIFICATION_REVERIFICATION_REQUESTED'
            : 'SELLER_VERIFICATION_DOCUMENT_REJECTED',
          resource: 'seller_verification_documents',
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent || null,
          details: JSON.stringify({
            sellerId: seller.id,
            documentId: docRow.id,
            documentType: def.documentType,
            reasonCode: feedback!.reasonCode,
            reason: feedback!.reason,
            correctiveInstructions: feedback!.correctiveInstructions,
            resubmissionEligible: updatedDoc.resubmissionEligible,
            verificationVersion: updatedSeller.verificationVersion,
          }),
        },
      });

      const notifEvent = NotificationEventFactory.storeVerificationEvent({
        eventType: isReverification
          ? 'STORE_VERIFICATION_REVERIFICATION_REQUIRED'
          : 'STORE_VERIFICATION_DOCUMENT_REJECTED',
        recipientId: seller.userId,
        sellerId: seller.id,
        storeId: store?.id,
        storeName,
        sellerName: sellerFullName,
        documentType: def.documentType,
        documentNameAr: def.titleAr,
        documentNameEn: def.titleEn,
        reasonCode: feedback!.reasonCode,
        reason: feedback!.reason,
        correctiveInstructions: feedback!.correctiveInstructions,
        notes: params.notes?.trim() || undefined,
        verificationVersion: updatedSeller.verificationVersion,
        operationId: params.operationId,
      });

      const enqueued = await notificationDispatcher.enqueueInTransaction(tx, notifEvent);

      return {
        seller: updatedSeller,
        document: updatedDoc,
        notificationId: enqueued.notificationId,
        deduplicatedNotification: enqueued.deduplicated,
        postCommit: {
          notificationId: enqueued.notificationId,
          socketSellerUserId: seller.userId,
          socketEvents: [
            {
              target: 'USER' as const,
              event: 'seller:verification_document_rejected',
              payload: {
                sellerId: seller.id,
                documentType: def.documentType,
                status: VerificationItemStatus.REJECTED,
                reasonCode: feedback!.reasonCode,
                reason: feedback!.reason,
                correctiveInstructions: feedback!.correctiveInstructions,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'USER' as const,
              event: 'seller:verification_updated',
              payload: {
                sellerId: seller.id,
                status: updatedSeller.status,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'ADMINS' as const,
              event: 'admin:seller_updated',
              payload: {
                sellerId: seller.id,
                documentType: def.documentType,
                documentStatus: VerificationItemStatus.REJECTED,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
          ],
        } satisfies PostCommitNotificationTask,
      };
    });

    await this.runPostCommitEffects(res.postCommit);
    const updatedView = await this.getAdminSellerDetail(
      params.sellerId,
      params.adminUserId
    );
    return {
      ...updatedView,
      reviewedDocument: updatedView.documents.find(
        (d) => d.documentType === def.documentType
      ),
      notificationId: res.notificationId,
      deduplicatedNotification: res.deduplicatedNotification,
    };
  }

  /**
   * Approves the entire store verification application ONLY after verifying every mandatory
   * item is present and APPROVED and no item remains REJECTED or awaiting reverification.
   */
  async approveApplication(params: {
    sellerId: string;
    adminUserId: string;
    notes?: string;
    expectedVersion?: number;
    operationId?: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }) {
    const now = new Date();
    const res = await prisma.$transaction(async (tx) => {
      await this.lockSellerRowTx(tx, params.sellerId);
      const seller = await this.ensureVerificationDocumentsTx(tx, params.sellerId);

      if (
        params.expectedVersion !== undefined &&
        seller.verificationVersion !== params.expectedVersion
      ) {
        throw new AppError(
          'تم تعديل طلب التوثيق بواسطة عملية متزامنة أخرى. يرجى التحديث وإعادة المحاولة',
          409,
          'CONCURRENT_VERIFICATION_CONFLICT'
        );
      }

      if (seller.status === SellerStatus.ACTIVE) {
        throw new AppError(
          'تم اعتماد هذا المتجر مسبقاً بالفعل',
          409,
          'SELLER_ALREADY_APPROVED'
        );
      }

      const { summary } = this.buildVerificationPayload({
        seller,
        historyRows: [],
        actorUserId: params.adminUserId,
      });

      if (!summary.canApproveApplication) {
        const firstBlocker = summary.blockingReasons[0];
        throw new AppError(
          `لا يمكن اعتماد المتجر قبل استكمال واعتماد كافة المتطلبات والمستندات الإلزامية (${firstBlocker?.reasonAr || 'بنود غير مكتملة'})`,
          400,
          'MANDATORY_DOCUMENTS_INCOMPLETE'
        );
      }

      const updatedSeller = await tx.seller.update({
        where: { id: seller.id },
        data: {
          status: SellerStatus.ACTIVE,
          verifiedAt: now,
          verificationNotes: params.notes?.trim() || null,
          rejectionReason: null,
          rejectionReasonCode: null,
          correctiveInstructions: null,
          lastReviewedByAdminId: params.adminUserId,
          lastReviewedAt: now,
          verificationVersion: { increment: 1 },
        },
        include: { user: true, stores: true },
      });

      await tx.store.updateMany({
        where: { sellerId: seller.id },
        data: { isVerified: true, isActive: true },
      });

      await tx.sellerVerificationHistory.create({
        data: {
          sellerId: seller.id,
          action: 'APPLICATION_APPROVED',
          previousStatus: seller.status,
          newStatus: SellerStatus.ACTIVE,
          reviewNotes: params.notes?.trim() || null,
          actorId: params.adminUserId,
          actorRole: 'ADMIN',
        },
      });

      await tx.auditLog.create({
        data: {
          userId: params.adminUserId,
          action: 'SELLER_APPROVED',
          resource: 'sellers',
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent || null,
          details: JSON.stringify({
            id: seller.id,
            notes: params.notes?.trim() || null,
            verificationVersion: updatedSeller.verificationVersion,
          }),
        },
      });

      const store = updatedSeller.stores?.[0];
      const storeName = store?.name || 'متجرك';
      const sellerFullName = `${updatedSeller.user?.firstName || ''} ${updatedSeller.user?.lastName || ''}`.trim();

      const notifEvent = NotificationEventFactory.storeVerificationEvent({
        eventType: 'STORE_VERIFICATION_APPROVED',
        recipientId: seller.userId,
        sellerId: seller.id,
        storeId: store?.id,
        storeName,
        sellerName: sellerFullName,
        notes: params.notes?.trim() || undefined,
        verificationVersion: updatedSeller.verificationVersion,
        operationId: params.operationId,
      });

      const enqueued = await notificationDispatcher.enqueueInTransaction(tx, notifEvent);

      return {
        updatedSeller,
        notificationId: enqueued.notificationId,
        deduplicatedNotification: enqueued.deduplicated,
        postCommit: {
          notificationId: enqueued.notificationId,
          socketSellerUserId: seller.userId,
          socketEvents: [
            {
              target: 'USER' as const,
              event: 'seller:verification_approved',
              payload: {
                sellerId: seller.id,
                status: SellerStatus.ACTIVE,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'USER' as const,
              event: 'seller:verification_updated',
              payload: {
                sellerId: seller.id,
                status: SellerStatus.ACTIVE,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'ADMINS' as const,
              event: 'admin:seller_updated',
              payload: {
                id: seller.id,
                sellerId: seller.id,
                status: SellerStatus.ACTIVE,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
          ],
        } satisfies PostCommitNotificationTask,
      };
    });

    await this.runPostCommitEffects(res.postCommit);
    return {
      ...res.updatedSeller,
      notificationId: res.notificationId,
      deduplicatedNotification: res.deduplicatedNotification,
    };
  }

  /**
   * Application-level rejection of a store verification request.
   * Requires both meaningful rejection reason and corrective instructions.
   * Preserves already-approved documents unless explicitly included in `rejectedDocumentTypes`.
   */
  async rejectApplication(params: {
    sellerId: string;
    adminUserId: string;
    reasonCode?: string;
    reason?: string;
    correctiveInstructions?: string;
    notes?: string;
    resubmissionEligible?: boolean;
    rejectedDocumentTypes?: string[];
    expectedVersion?: number;
    operationId?: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }) {
    const feedback = validateRejectionFeedback({
      reasonCode: params.reasonCode,
      reason: params.reason,
      correctiveInstructions: params.correctiveInstructions,
    });

    const explicitRejectedSet = new Set<VerificationDocumentType>();
    for (const rawType of params.rejectedDocumentTypes || []) {
      const def = getDocumentDefinition(String(rawType));
      explicitRejectedSet.add(def.documentType);
    }

    const now = new Date();
    const res = await prisma.$transaction(async (tx) => {
      await this.lockSellerRowTx(tx, params.sellerId);
      const seller = await this.ensureVerificationDocumentsTx(tx, params.sellerId);

      if (
        params.expectedVersion !== undefined &&
        seller.verificationVersion !== params.expectedVersion
      ) {
        throw new AppError(
          'تم تحديث حالة التوثيق بواسطة مشرف آخر. يرجى تحديث البيانات وإعادة المحاولة',
          409,
          'CONCURRENT_VERIFICATION_CONFLICT'
        );
      }

      const resubEligible = params.resubmissionEligible !== false;

      const updatedSeller = await tx.seller.update({
        where: { id: seller.id },
        data: {
          status: SellerStatus.REJECTED,
          rejectionReasonCode: feedback.reasonCode,
          rejectionReason: feedback.reason,
          correctiveInstructions: feedback.correctiveInstructions,
          verificationNotes: params.notes?.trim() || null,
          resubmissionEligible: resubEligible,
          lastReviewedByAdminId: params.adminUserId,
          lastReviewedAt: now,
          verificationVersion: { increment: 1 },
        },
        include: { user: true, stores: true },
      });

      await tx.store.updateMany({
        where: { sellerId: seller.id },
        data: { isVerified: false, isActive: false },
      });

      for (const docRow of seller.verificationDocuments) {
        if (!explicitRejectedSet.has(docRow.documentType)) {
          // Preserve APPROVED and other untouched item statuses
          continue;
        }
        await tx.sellerVerificationDocument.update({
          where: { id: docRow.id },
          data: {
            status: VerificationItemStatus.REJECTED,
            rejectionReasonCode: feedback.reasonCode,
            rejectionReason: feedback.reason,
            correctiveInstructions: feedback.correctiveInstructions,
            reviewNotes: params.notes?.trim() || null,
            reviewedByAdminId: params.adminUserId,
            reviewedAt: now,
            resubmissionEligible: resubEligible,
            reverificationRequired: false,
            version: { increment: 1 },
          },
        });

        await tx.sellerVerificationHistory.create({
          data: {
            sellerId: seller.id,
            documentId: docRow.id,
            documentType: docRow.documentType,
            action: 'DOCUMENT_REJECTED',
            previousStatus: docRow.status,
            newStatus: VerificationItemStatus.REJECTED,
            previousFileUrl: docRow.fileUrl,
            rejectionReasonCode: feedback.reasonCode,
            rejectionReason: feedback.reason,
            correctiveInstructions: feedback.correctiveInstructions,
            reviewNotes: params.notes?.trim() || null,
            actorId: params.adminUserId,
            actorRole: 'ADMIN',
            resubmissionEligible: resubEligible,
          },
        });
      }

      await tx.sellerVerificationHistory.create({
        data: {
          sellerId: seller.id,
          action: 'APPLICATION_REJECTED',
          previousStatus: seller.status,
          newStatus: SellerStatus.REJECTED,
          rejectionReasonCode: feedback.reasonCode,
          rejectionReason: feedback.reason,
          correctiveInstructions: feedback.correctiveInstructions,
          reviewNotes: params.notes?.trim() || null,
          actorId: params.adminUserId,
          actorRole: 'ADMIN',
          resubmissionEligible: resubEligible,
          metadata:
            explicitRejectedSet.size > 0
              ? JSON.stringify({ rejectedDocumentTypes: Array.from(explicitRejectedSet) })
              : null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: params.adminUserId,
          action: 'SELLER_REJECTED',
          resource: 'sellers',
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent || null,
          details: JSON.stringify({
            id: seller.id,
            reasonCode: feedback.reasonCode,
            reason: feedback.reason,
            correctiveInstructions: feedback.correctiveInstructions,
            resubmissionEligible: resubEligible,
            rejectedDocumentTypes: Array.from(explicitRejectedSet),
            verificationVersion: updatedSeller.verificationVersion,
          }),
        },
      });

      const store = updatedSeller.stores?.[0];
      const storeName = store?.name || 'متجرك';
      const sellerFullName = `${updatedSeller.user?.firstName || ''} ${updatedSeller.user?.lastName || ''}`.trim();

      const notifEvent = NotificationEventFactory.storeVerificationEvent({
        eventType: 'STORE_VERIFICATION_REJECTED',
        recipientId: seller.userId,
        sellerId: seller.id,
        storeId: store?.id,
        storeName,
        sellerName: sellerFullName,
        reasonCode: feedback.reasonCode,
        reason: feedback.reason,
        correctiveInstructions: feedback.correctiveInstructions,
        notes: params.notes?.trim() || undefined,
        verificationVersion: updatedSeller.verificationVersion,
        operationId: params.operationId,
      });

      const enqueued = await notificationDispatcher.enqueueInTransaction(tx, notifEvent);

      return {
        updatedSeller,
        notificationId: enqueued.notificationId,
        deduplicatedNotification: enqueued.deduplicated,
        postCommit: {
          notificationId: enqueued.notificationId,
          socketSellerUserId: seller.userId,
          socketEvents: [
            {
              target: 'USER' as const,
              event: 'seller:verification_rejected',
              payload: {
                sellerId: seller.id,
                status: SellerStatus.REJECTED,
                reasonCode: feedback.reasonCode,
                reason: feedback.reason,
                correctiveInstructions: feedback.correctiveInstructions,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'USER' as const,
              event: 'seller:verification_updated',
              payload: {
                sellerId: seller.id,
                status: SellerStatus.REJECTED,
                reason: feedback.reason,
                correctiveInstructions: feedback.correctiveInstructions,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'ADMINS' as const,
              event: 'admin:seller_updated',
              payload: {
                id: seller.id,
                sellerId: seller.id,
                status: SellerStatus.REJECTED,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
          ],
        } satisfies PostCommitNotificationTask,
      };
    });

    await this.runPostCommitEffects(res.postCommit);
    return {
      ...res.updatedSeller,
      notificationId: res.notificationId,
      deduplicatedNotification: res.deduplicatedNotification,
    };
  }

  /**
   * Marks a verification review pass completed and sends summary review completion notification.
   */
  async completeReview(params: {
    sellerId: string;
    adminUserId: string;
    notes?: string;
    expectedVersion?: number;
    operationId?: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }) {
    const now = new Date();
    const res = await prisma.$transaction(async (tx) => {
      await this.lockSellerRowTx(tx, params.sellerId);
      const seller = await this.ensureVerificationDocumentsTx(tx, params.sellerId);

      if (
        params.expectedVersion !== undefined &&
        seller.verificationVersion !== params.expectedVersion
      ) {
        throw new AppError(
          'تم تعديل حالة التوثيق بواسطة عملية أخرى. يرجى تحديث الصفحة',
          409,
          'CONCURRENT_VERIFICATION_CONFLICT'
        );
      }

      const { summary } = this.buildVerificationPayload({
        seller,
        historyRows: [],
        actorUserId: params.adminUserId,
      });

      const updatedSeller = await tx.seller.update({
        where: { id: seller.id },
        data: {
          lastReviewedByAdminId: params.adminUserId,
          lastReviewedAt: now,
          verificationNotes: params.notes?.trim() || seller.verificationNotes,
          verificationVersion: { increment: 1 },
        },
        include: { user: true, stores: true },
      });

      await tx.sellerVerificationHistory.create({
        data: {
          sellerId: seller.id,
          action: 'REVIEW_COMPLETED',
          previousStatus: seller.status,
          newStatus: updatedSeller.status,
          reviewNotes: params.notes?.trim() || null,
          actorId: params.adminUserId,
          actorRole: 'ADMIN',
          metadata: JSON.stringify({
            approvedCount: summary.approvedCount,
            rejectedCount: summary.rejectedCount,
            pendingCount: summary.pendingCount,
          }),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: params.adminUserId,
          action: 'SELLER_VERIFICATION_REVIEW_COMPLETED',
          resource: 'sellers',
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent || null,
          details: JSON.stringify({
            sellerId: seller.id,
            summary,
            verificationVersion: updatedSeller.verificationVersion,
          }),
        },
      });

      const store = updatedSeller.stores?.[0];
      const storeName = store?.name || 'متجرك';
      const sellerFullName = `${updatedSeller.user?.firstName || ''} ${updatedSeller.user?.lastName || ''}`.trim();

      const nextActionAr =
        summary.rejectedCount > 0
          ? 'يرجى استبدال المستندات المرفوضة وفق التعليمات الموضحة.'
          : summary.canApproveApplication
          ? 'اكتملت جميع المستندات بنجاح.'
          : 'المستندات المتبقية قيد الاستكمال والمراجعة.';
      const nextActionEn =
        summary.rejectedCount > 0
          ? 'Please replace rejected documents following the provided instructions.'
          : summary.canApproveApplication
          ? 'All mandatory requirements passed.'
          : 'Remaining items are under review.';

      const notifEvent = NotificationEventFactory.storeVerificationEvent({
        eventType: 'STORE_VERIFICATION_REVIEW_COMPLETED',
        recipientId: seller.userId,
        sellerId: seller.id,
        storeId: store?.id,
        storeName,
        sellerName: sellerFullName,
        approvedCount: summary.approvedCount,
        rejectedCount: summary.rejectedCount,
        pendingCount: summary.pendingCount,
        nextActionAr,
        nextActionEn,
        notes: params.notes?.trim() || undefined,
        verificationVersion: updatedSeller.verificationVersion,
        operationId: params.operationId,
      });

      const enqueued = await notificationDispatcher.enqueueInTransaction(tx, notifEvent);

      return {
        updatedSeller,
        summary,
        notificationId: enqueued.notificationId,
        deduplicatedNotification: enqueued.deduplicated,
        postCommit: {
          notificationId: enqueued.notificationId,
          socketSellerUserId: seller.userId,
          socketEvents: [
            {
              target: 'USER' as const,
              event: 'seller:verification_updated',
              payload: {
                sellerId: seller.id,
                status: updatedSeller.status,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'ADMINS' as const,
              event: 'admin:seller_updated',
              payload: {
                sellerId: seller.id,
                status: updatedSeller.status,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
          ],
        } satisfies PostCommitNotificationTask,
      };
    });

    await this.runPostCommitEffects(res.postCommit);
    return {
      ...(await this.getAdminSellerDetail(params.sellerId, params.adminUserId)),
      notificationId: res.notificationId,
      deduplicatedNotification: res.deduplicatedNotification,
    };
  }

  /**
   * Seller replaces & resubmits a single rejected/pending/reverification-required item.
   * Rejects modification of already APPROVED items unless reverificationRequired is true.
   * Preserves previous submission and review history and leaves approved sibling items intact.
   */
  async resubmitDocument(params: {
    sellerId: string;
    actorUserId: string;
    documentType: string;
    fileUrl?: string;
    mimeType?: string;
    fileSize?: number;
    metadataUpdates?: {
      storeName?: string;
      businessType?: string;
      crNumber?: string;
      taxNumber?: string;
      idNumber?: string;
      sellerName?: string;
      phone?: string;
      email?: string;
      walletProvider?: string;
      walletNumber?: string;
      holderName?: string;
    };
    operationId?: string;
  }) {
    const def = getDocumentDefinition(params.documentType);
    const now = new Date();

    const res = await prisma.$transaction(async (tx) => {
      await this.lockSellerRowTx(tx, params.sellerId);
      const seller = await this.ensureVerificationDocumentsTx(tx, params.sellerId);

      if (seller.userId !== params.actorUserId) {
        throw new AppError('غير مصرح بتعديل مستندات هذا المتجر', 403, 'FORBIDDEN_SELLER_ACCESS');
      }

      const docRow = seller.verificationDocuments.find(
        (d) => d.documentType === def.documentType
      );
      if (!docRow) {
        throw new AppError('بند التوثيق غير موجود', 404, 'VERIFICATION_DOCUMENT_NOT_FOUND');
      }

      if (
        docRow.status === VerificationItemStatus.APPROVED &&
        !docRow.reverificationRequired
      ) {
        throw new AppError(
          'لا يمكن تعديل أو استبدال مستند معتمد بالفعل دون طلب إعادة تحقق رسمي من الإدارة',
          403,
          'APPROVED_DOCUMENT_LOCKED'
        );
      }

      if (!docRow.resubmissionEligible && docRow.status === VerificationItemStatus.REJECTED) {
        throw new AppError(
          'غير مؤهل لإعادة تقديم هذا المستند حالياً. يرجى التواصل مع الدعم الفني',
          403,
          'RESUBMISSION_NOT_ELIGIBLE'
        );
      }

      const knownUrls = [
        seller.idFrontUrl,
        seller.idBackUrl,
        seller.idSelfieUrl,
        seller.businessDocUrl,
        ...seller.verificationDocuments.map((d) => d.fileUrl),
      ];

      let validatedAsset: {
        normalizedUrl: string;
        storageKey: string;
        mimeType: string;
        fileSize: number | null;
        checksum: string | null;
      } | null = null;

      const sellerData: Record<string, any> = {
        verificationVersion: { increment: 1 },
      };

      // Reopen overall seller application to PENDING_VERIFICATION when previously rejected
      if (seller.status === SellerStatus.REJECTED) {
        sellerData.status = SellerStatus.PENDING_VERIFICATION;
        sellerData.rejectionReason = null;
        sellerData.rejectionReasonCode = null;
        sellerData.correctiveInstructions = null;
      }

      if (def.kind === 'FILE') {
        validatedAsset = await this.validateSubmittedDocumentAsset({
          documentType: def.documentType,
          fileUrl: params.fileUrl || '',
          sellerUserId: seller.userId,
          knownSellerUrls: knownUrls,
          mimeType: params.mimeType,
          fileSize: params.fileSize,
        });
        if (def.sellerField) {
          sellerData[def.sellerField] = validatedAsset.normalizedUrl;
        }
      } else {
        const meta = params.metadataUpdates || {};
        if (def.documentType === 'STORE_INFO') {
          if (meta.sellerName || meta.phone || meta.email) {
            const userUpdate: Record<string, any> = {};
            if (typeof meta.sellerName === 'string' && meta.sellerName.trim()) {
              const parts = meta.sellerName.trim().split(/\s+/);
              userUpdate.firstName = parts[0] || seller.user?.firstName;
              userUpdate.lastName = parts.slice(1).join(' ') || seller.user?.lastName;
            }
            if (typeof meta.phone === 'string' && meta.phone.trim()) {
              userUpdate.phone = meta.phone.trim();
            }
            if (typeof meta.email === 'string' && meta.email.trim()) {
              userUpdate.email = meta.email.trim();
            }
            if (Object.keys(userUpdate).length > 0) {
              await tx.user.update({ where: { id: seller.userId }, data: userUpdate });
            }
          }
          if (typeof meta.storeName === 'string' && meta.storeName.trim() && seller.stores?.[0]) {
            await tx.store.update({
              where: { id: seller.stores[0].id },
              data: { name: meta.storeName.trim() },
            });
          }
          if (meta.businessType !== undefined) sellerData.businessType = meta.businessType;
          if (meta.crNumber !== undefined) sellerData.crNumber = meta.crNumber;
          if (meta.taxNumber !== undefined) sellerData.taxNumber = meta.taxNumber;
          if (meta.idNumber !== undefined) sellerData.idNumber = meta.idNumber;
        } else if (def.documentType === 'BANK_PAYMENT') {
          if (meta.walletNumber && meta.walletProvider) {
            const rawNum = meta.walletNumber.trim();
            const masked =
              rawNum.length > 4
                ? `****${rawNum.slice(-4)}`
                : '****';
            await tx.sellerSavedWallet.create({
              data: {
                sellerId: seller.id,
                provider: meta.walletProvider.trim().toUpperCase(),
                walletNumberMasked: masked,
                walletNumberFull: rawNum,
                holderName: meta.holderName?.trim() || null,
                isVerified: false,
              },
            });
          }
        }
      }

      const updatedSeller = await tx.seller.update({
        where: { id: seller.id },
        data: sellerData,
        include: { stores: true, user: true },
      });

      const nextStatus =
        docRow.status === VerificationItemStatus.REJECTED || docRow.submissionCount > 0
          ? VerificationItemStatus.RESUBMITTED
          : VerificationItemStatus.PENDING;

      const updatedDoc = await tx.sellerVerificationDocument.update({
        where: { id: docRow.id },
        data: {
          status: nextStatus,
          fileUrl: validatedAsset?.normalizedUrl ?? docRow.fileUrl,
          storageKey: validatedAsset?.storageKey ?? docRow.storageKey,
          mimeType: validatedAsset?.mimeType ?? docRow.mimeType,
          fileSize: validatedAsset?.fileSize ?? docRow.fileSize,
          checksum: validatedAsset?.checksum ?? docRow.checksum,
          rejectionReasonCode: null,
          rejectionReason: null,
          correctiveInstructions: null,
          reverificationRequired: false,
          resubmissionEligible: true,
          submissionCount: { increment: 1 },
          submittedAt: docRow.submittedAt || now,
          resubmittedAt: now,
          version: { increment: 1 },
        },
      });

      await tx.sellerVerificationHistory.create({
        data: {
          sellerId: seller.id,
          documentId: docRow.id,
          documentType: def.documentType,
          action:
            nextStatus === VerificationItemStatus.RESUBMITTED
              ? 'RESUBMITTED'
              : 'SUBMITTED',
          previousStatus: docRow.status,
          newStatus: nextStatus,
          previousFileUrl: docRow.fileUrl,
          newFileUrl: validatedAsset?.normalizedUrl ?? docRow.fileUrl,
          rejectionReasonCode: docRow.rejectionReasonCode,
          rejectionReason: docRow.rejectionReason,
          correctiveInstructions: docRow.correctiveInstructions,
          actorId: seller.userId,
          actorRole: 'SELLER',
          resubmissionEligible: true,
        },
      });

      const store = updatedSeller.stores?.[0];
      const storeName = store?.name || 'متجرك';
      const sellerFullName = `${updatedSeller.user?.firstName || ''} ${updatedSeller.user?.lastName || ''}`.trim() || 'التاجر';

      const sellerEvent = NotificationEventFactory.storeVerificationEvent({
        eventType: 'STORE_VERIFICATION_RESUBMITTED',
        recipientId: seller.userId,
        sellerId: seller.id,
        storeId: store?.id,
        storeName,
        sellerName: sellerFullName,
        documentType: def.documentType,
        documentNameAr: def.titleAr,
        documentNameEn: def.titleEn,
        verificationVersion: updatedSeller.verificationVersion,
        operationId: params.operationId,
      });

      const enqueued = await notificationDispatcher.enqueueInTransaction(tx, sellerEvent);

      return {
        updatedSeller,
        updatedDoc,
        notificationId: enqueued.notificationId,
        deduplicatedNotification: enqueued.deduplicated,
        postCommit: {
          notificationId: enqueued.notificationId,
          adminAlert: {
            eventType: 'ADMIN_SELLER_VERIFICATION_RESUBMITTED',
            sellerId: seller.id,
            storeName,
            sellerName: sellerFullName,
            titleAr: 'إعادة إرسال مستند توثيق للمراجعة 📋',
            titleEn: 'Verification Document Resubmitted 📋',
            messageAr: `قام التاجر ${sellerFullName} بإعادة إرسال (${def.titleAr}) لمتجر "${storeName}" للمراجعة.`,
            messageEn: `Seller ${sellerFullName} resubmitted (${def.titleEn}) for "${storeName}" review.`,
            documentType: def.documentType,
          },
          socketSellerUserId: seller.userId,
          socketEvents: [
            {
              target: 'USER' as const,
              event: 'seller:verification_updated',
              payload: {
                sellerId: seller.id,
                status: updatedSeller.status,
                documentType: def.documentType,
                documentStatus: updatedDoc.status,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'ADMINS' as const,
              event: 'admin:seller_updated',
              payload: {
                sellerId: seller.id,
                status: updatedSeller.status,
                documentType: def.documentType,
                documentStatus: updatedDoc.status,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
          ],
        } satisfies PostCommitNotificationTask,
      };
    });

    await this.runPostCommitEffects(res.postCommit);
    return this.getSellerVerificationView(params.sellerId, params.actorUserId);
  }

  /**
   * Backward-compatible batch handler for PATCH /sellers/verification & POST /sellers/me/onboarding.
   * Blocks changing already-APPROVED documents unless reverificationRequired is true,
   * validates newly supplied files, preserves approved items, and notifies Seller + Admins.
   */
  async updateVerificationBatch(params: {
    sellerId: string;
    actorUserId: string;
    payload: {
      sellerName?: string;
      storeName?: string;
      phone?: string;
      email?: string;
      businessType?: string;
      crNumber?: string;
      taxNumber?: string;
      idNumber?: string;
      idFrontUrl?: string;
      idBackUrl?: string;
      idSelfieUrl?: string;
      businessDocUrl?: string;
      isOnboarded?: boolean;
    };
    source: 'VERIFICATION' | 'ONBOARDING' | 'PROFILE';
    operationId?: string;
  }) {
    const p = params.payload;
    const now = new Date();

    const filePairs: Array<{
      docType: VerificationDocumentType;
      field: 'idFrontUrl' | 'idBackUrl' | 'idSelfieUrl' | 'businessDocUrl';
      incoming?: string;
    }> = [
      { docType: 'ID_FRONT', field: 'idFrontUrl', incoming: p.idFrontUrl },
      { docType: 'ID_BACK', field: 'idBackUrl', incoming: p.idBackUrl },
      { docType: 'SELFIE', field: 'idSelfieUrl', incoming: p.idSelfieUrl },
      { docType: 'BUSINESS_LICENSE', field: 'businessDocUrl', incoming: p.businessDocUrl },
    ];

    const res = await prisma.$transaction(async (tx) => {
      await this.lockSellerRowTx(tx, params.sellerId);
      const seller = await this.ensureVerificationDocumentsTx(tx, params.sellerId);

      if (seller.userId !== params.actorUserId) {
        throw new AppError('غير مصرح بتعديل بيانات هذا التاجر', 403, 'FORBIDDEN_SELLER_ACCESS');
      }

      const knownUrls = [
        seller.idFrontUrl,
        seller.idBackUrl,
        seller.idSelfieUrl,
        seller.businessDocUrl,
        ...seller.verificationDocuments.map((d) => d.fileUrl),
      ];

      const docByType = new Map(
        seller.verificationDocuments.map((d) => [d.documentType, d])
      );

      const sellerData: Record<string, any> = {};
      if (p.businessType !== undefined) sellerData.businessType = p.businessType;
      if (p.crNumber !== undefined) sellerData.crNumber = p.crNumber;
      if (p.taxNumber !== undefined) sellerData.taxNumber = p.taxNumber;
      if (p.idNumber !== undefined) sellerData.idNumber = p.idNumber;
      if (p.isOnboarded !== undefined) sellerData.isOnboarded = p.isOnboarded;

      const changedDocs: Array<{
        docRow: any;
        docType: VerificationDocumentType;
        normalizedUrl: string;
        storageKey: string;
        mimeType: string;
        fileSize: number | null;
        checksum: string | null;
        wasRejected: boolean;
      }> = [];

      for (const pair of filePairs) {
        if (pair.incoming === undefined) continue;
        const incomingTrimmed = (pair.incoming || '').trim();
        if (!incomingTrimmed) continue;

        const docRow = docByType.get(pair.docType)!;
        const currentRaw = docRow.fileUrl || (seller as any)[pair.field] || '';
        const currentKey = currentRaw ? storageService.cleanKey(currentRaw) : '';
        const incomingKey = storageService.cleanKey(incomingTrimmed);
        const isUnchangedKey = Boolean(currentKey && incomingKey && currentKey === incomingKey);

        if (isUnchangedKey) {
          // Unchanged file passed back by legacy form payload: preserve its status untouched!
          continue;
        }

        if (
          docRow.status === VerificationItemStatus.APPROVED &&
          !docRow.reverificationRequired
        ) {
          throw new AppError(
            `لا يمكن استبدال (${VERIFICATION_DOCUMENT_DEFINITIONS[pair.docType].titleAr}) لأنه معتمد بالفعل دون طلب إعادة تحقق من الإدارة`,
            403,
            'APPROVED_DOCUMENT_LOCKED'
          );
        }

        const validated = await this.validateSubmittedDocumentAsset({
          documentType: pair.docType,
          fileUrl: incomingTrimmed,
          sellerUserId: seller.userId,
          knownSellerUrls: knownUrls,
        });

        sellerData[pair.field] = validated.normalizedUrl;
        changedDocs.push({
          docRow,
          docType: pair.docType,
          normalizedUrl: validated.normalizedUrl,
          storageKey: validated.storageKey,
          mimeType: validated.mimeType,
          fileSize: validated.fileSize,
          checksum: validated.checksum,
          wasRejected: docRow.status === VerificationItemStatus.REJECTED,
        });
      }

      // Guard STORE_INFO changes if STORE_INFO was approved without reverificationRequired
      const hasStoreInfoFields =
        p.storeName !== undefined ||
        p.businessType !== undefined ||
        p.crNumber !== undefined ||
        p.taxNumber !== undefined ||
        p.idNumber !== undefined;

      const storeInfoRow = docByType.get('STORE_INFO');
      let storeInfoChanged = false;
      if (hasStoreInfoFields) {
        const store = seller.stores?.[0];
        const diffBusinessType =
          p.businessType !== undefined && p.businessType !== seller.businessType;
        const diffCr = p.crNumber !== undefined && p.crNumber !== seller.crNumber;
        const diffTax = p.taxNumber !== undefined && p.taxNumber !== seller.taxNumber;
        const diffId = p.idNumber !== undefined && p.idNumber !== seller.idNumber;
        const diffStoreName =
          p.storeName !== undefined && store && p.storeName.trim() !== store.name;
        storeInfoChanged = Boolean(
          diffBusinessType || diffCr || diffTax || diffId || diffStoreName
        );

        if (
          storeInfoChanged &&
          storeInfoRow?.status === VerificationItemStatus.APPROVED &&
          !storeInfoRow.reverificationRequired
        ) {
          throw new AppError(
            'تم اعتماد بيانات المتجر والهوية بالفعل ولا يمكن تعديلها إلا بعد طلب إعادة تحقق من الإدارة',
            403,
            'APPROVED_DOCUMENT_LOCKED'
          );
        }
      }

      if (seller.user && (p.sellerName !== undefined || p.phone !== undefined || p.email !== undefined)) {
        const userUpdate: Record<string, any> = {};
        if (typeof p.sellerName === 'string' && p.sellerName.trim()) {
          const parts = p.sellerName.trim().split(/\s+/);
          userUpdate.firstName = parts[0] || seller.user.firstName;
          userUpdate.lastName = parts.slice(1).join(' ') || seller.user.lastName;
        }
        if (typeof p.phone === 'string' && p.phone.trim()) userUpdate.phone = p.phone.trim();
        if (typeof p.email === 'string' && p.email.trim()) userUpdate.email = p.email.trim();
        if (Object.keys(userUpdate).length > 0) {
          await tx.user.update({ where: { id: seller.userId }, data: userUpdate });
        }
      }

      if (p.storeName !== undefined && seller.stores?.length > 0) {
        await tx.store.update({
          where: { id: seller.stores[0].id },
          data: { name: p.storeName.trim() },
        });
      }

      const shouldTransitionPending =
        params.source !== 'PROFILE' ||
        changedDocs.length > 0 ||
        (seller.status === SellerStatus.REJECTED && storeInfoChanged);

      if (shouldTransitionPending && seller.status !== SellerStatus.ACTIVE) {
        sellerData.status = SellerStatus.PENDING_VERIFICATION;
        sellerData.rejectionReason = null;
        sellerData.rejectionReasonCode = null;
        sellerData.correctiveInstructions = null;
      }
      if (changedDocs.length > 0 || storeInfoChanged || params.source !== 'PROFILE') {
        sellerData.verificationVersion = { increment: 1 };
      }

      const updatedSeller = await tx.seller.update({
        where: { id: seller.id },
        data: sellerData,
        include: { stores: true, user: true },
      });

      for (const ch of changedDocs) {
        const nextStatus = ch.wasRejected || ch.docRow.submissionCount > 0
          ? VerificationItemStatus.RESUBMITTED
          : VerificationItemStatus.PENDING;

        await tx.sellerVerificationDocument.update({
          where: { id: ch.docRow.id },
          data: {
            status: nextStatus,
            fileUrl: ch.normalizedUrl,
            storageKey: ch.storageKey,
            mimeType: ch.mimeType,
            fileSize: ch.fileSize,
            checksum: ch.checksum,
            rejectionReasonCode: null,
            rejectionReason: null,
            correctiveInstructions: null,
            reverificationRequired: false,
            resubmissionEligible: true,
            submissionCount: { increment: 1 },
            submittedAt: ch.docRow.submittedAt || now,
            resubmittedAt: nextStatus === VerificationItemStatus.RESUBMITTED ? now : null,
            version: { increment: 1 },
          },
        });

        await tx.sellerVerificationHistory.create({
          data: {
            sellerId: seller.id,
            documentId: ch.docRow.id,
            documentType: ch.docType,
            action: nextStatus === VerificationItemStatus.RESUBMITTED ? 'RESUBMITTED' : 'SUBMITTED',
            previousStatus: ch.docRow.status,
            newStatus: nextStatus,
            previousFileUrl: ch.docRow.fileUrl,
            newFileUrl: ch.normalizedUrl,
            rejectionReasonCode: ch.docRow.rejectionReasonCode,
            rejectionReason: ch.docRow.rejectionReason,
            correctiveInstructions: ch.docRow.correctiveInstructions,
            actorId: seller.userId,
            actorRole: 'SELLER',
            resubmissionEligible: true,
          },
        });
      }

      if (storeInfoChanged && storeInfoRow && storeInfoRow.status !== VerificationItemStatus.APPROVED) {
        const nextStoreStatus =
          storeInfoRow.status === VerificationItemStatus.REJECTED || storeInfoRow.submissionCount > 0
            ? VerificationItemStatus.RESUBMITTED
            : VerificationItemStatus.PENDING;

        await tx.sellerVerificationDocument.update({
          where: { id: storeInfoRow.id },
          data: {
            status: nextStoreStatus,
            rejectionReasonCode: null,
            rejectionReason: null,
            correctiveInstructions: null,
            reverificationRequired: false,
            submissionCount: { increment: 1 },
            submittedAt: storeInfoRow.submittedAt || now,
            resubmittedAt:
              nextStoreStatus === VerificationItemStatus.RESUBMITTED ? now : null,
            version: { increment: 1 },
          },
        });

        await tx.sellerVerificationHistory.create({
          data: {
            sellerId: seller.id,
            documentId: storeInfoRow.id,
            documentType: 'STORE_INFO',
            action:
              nextStoreStatus === VerificationItemStatus.RESUBMITTED
                ? 'RESUBMITTED'
                : 'SUBMITTED',
            previousStatus: storeInfoRow.status,
            newStatus: nextStoreStatus,
            rejectionReasonCode: storeInfoRow.rejectionReasonCode,
            rejectionReason: storeInfoRow.rejectionReason,
            correctiveInstructions: storeInfoRow.correctiveInstructions,
            actorId: seller.userId,
            actorRole: 'SELLER',
            resubmissionEligible: true,
          },
        });
      }

      let notificationId: string | undefined;
      let postCommit: PostCommitNotificationTask = {
        socketSellerUserId: seller.userId,
        socketEvents: [],
      };

      if (params.source !== 'PROFILE' || changedDocs.length > 0) {
        const store = updatedSeller.stores?.[0];
        const storeName = store?.name || 'متجرك';
        const sellerFullName = `${updatedSeller.user?.firstName || ''} ${updatedSeller.user?.lastName || ''}`.trim() || 'التاجر';
        const hasResub = changedDocs.some((c) => c.wasRejected);
        const primaryChangedDoc = changedDocs[0]?.docType;

        const sellerEvent = NotificationEventFactory.storeVerificationEvent({
          eventType: hasResub
            ? 'STORE_VERIFICATION_RESUBMITTED'
            : 'STORE_VERIFICATION_SUBMITTED',
          recipientId: seller.userId,
          sellerId: seller.id,
          storeId: store?.id,
          storeName,
          sellerName: sellerFullName,
          documentType: primaryChangedDoc,
          verificationVersion: updatedSeller.verificationVersion,
          operationId: params.operationId,
        });

        const enqueued = await notificationDispatcher.enqueueInTransaction(tx, sellerEvent);
        notificationId = enqueued.notificationId;

        postCommit = {
          notificationId: enqueued.notificationId,
          adminAlert: {
            eventType: hasResub
              ? 'ADMIN_SELLER_VERIFICATION_RESUBMITTED'
              : 'ADMIN_SELLER_VERIFICATION_SUBMITTED',
            sellerId: seller.id,
            storeName,
            sellerName: sellerFullName,
            titleAr: hasResub
              ? 'إعادة إرسال وثائق توثيق للمراجعة 📋'
              : 'طلب توثيق متجر جديد 📋',
            titleEn: hasResub
              ? 'Verification Documents Resubmitted 📋'
              : 'New Store Verification Submitted 📋',
            messageAr: hasResub
              ? `قام التاجر ${sellerFullName} بتحديث وإعادة إرسال وثائق توثيق "${storeName}" للمراجعة.`
              : `قدم التاجر ${sellerFullName} وثائق توثيق المتجر "${storeName}" للمراجعة والاعتماد.`,
            messageEn: hasResub
              ? `Seller ${sellerFullName} resubmitted verification documents for "${storeName}".`
              : `Seller ${sellerFullName} submitted verification documents for "${storeName}".`,
            documentType: primaryChangedDoc,
          },
          socketSellerUserId: seller.userId,
          socketEvents: [
            {
              target: 'USER' as const,
              event: 'seller:verification_submitted',
              payload: {
                sellerId: seller.id,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'USER' as const,
              event: 'seller:verification_updated',
              payload: {
                sellerId: seller.id,
                status: updatedSeller.status,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
            {
              target: 'ADMINS' as const,
              event: 'admin:seller_updated',
              payload: {
                sellerId: seller.id,
                status: updatedSeller.status,
                verificationVersion: updatedSeller.verificationVersion,
              },
            },
          ],
        };
      }

      return { updatedSeller, notificationId, postCommit };
    });

    await this.runPostCommitEffects(res.postCommit);
    return res.updatedSeller;
  }
}

export const sellerVerificationService = SellerVerificationService.get();

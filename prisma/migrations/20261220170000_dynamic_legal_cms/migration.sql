-- SOUQNAA Dynamic Legal CMS Migration
-- DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT AUTHORIZATION.
-- Safe, additive, zero modification to existing tables or user records.

DO $$ BEGIN
  CREATE TYPE "LegalAudience" AS ENUM ('CUSTOMER', 'SELLER');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "LegalDocumentType" AS ENUM ('PRIVACY_POLICY', 'TERMS_CONDITIONS');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "LegalDocumentStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "legal_documents" (
  "id" TEXT NOT NULL,
  "audience" "LegalAudience" NOT NULL,
  "type" "LegalDocumentType" NOT NULL,
  "slug" TEXT NOT NULL,
  "currentPublishedVersionId" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legal_documents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "legal_documents_slug_key"
  ON "legal_documents"("slug");
CREATE UNIQUE INDEX IF NOT EXISTS "legal_documents_audience_type_key"
  ON "legal_documents"("audience", "type");
CREATE INDEX IF NOT EXISTS "legal_documents_audience_isActive_idx"
  ON "legal_documents"("audience", "isActive");

CREATE TABLE IF NOT EXISTS "legal_document_versions" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "versionNumber" INTEGER NOT NULL,
  "versionLabel" TEXT NOT NULL,
  "status" "LegalDocumentStatus" NOT NULL DEFAULT 'DRAFT',
  "titleAr" TEXT NOT NULL,
  "titleEn" TEXT NOT NULL,
  "summaryAr" TEXT,
  "summaryEn" TEXT,
  "contentHtmlAr" TEXT NOT NULL,
  "contentHtmlEn" TEXT NOT NULL,
  "effectiveAt" TIMESTAMP(3),
  "scheduledPublishAt" TIMESTAMP(3),
  "publishedAt" TIMESTAMP(3),
  "archivedAt" TIMESTAMP(3),
  "requiresReacceptance" BOOLEAN NOT NULL DEFAULT false,
  "changeNote" TEXT,
  "rolledBackFromVersionId" TEXT,
  "createdById" TEXT,
  "reviewedById" TEXT,
  "publishedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legal_document_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legal_document_versions_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "legal_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "legal_document_versions_documentId_versionNumber_key"
  ON "legal_document_versions"("documentId", "versionNumber");
CREATE INDEX IF NOT EXISTS "legal_document_versions_documentId_status_idx"
  ON "legal_document_versions"("documentId", "status");
CREATE INDEX IF NOT EXISTS "legal_document_versions_status_scheduledPublishAt_idx"
  ON "legal_document_versions"("status", "scheduledPublishAt");

CREATE TABLE IF NOT EXISTS "legal_document_acceptances" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "audience" "LegalAudience" NOT NULL,
  "documentId" TEXT NOT NULL,
  "documentType" "LegalDocumentType" NOT NULL,
  "documentVersionId" TEXT NOT NULL,
  "versionLabel" TEXT NOT NULL,
  "appType" TEXT NOT NULL,
  "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  CONSTRAINT "legal_document_acceptances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legal_document_acceptances_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "legal_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "legal_document_acceptances_documentVersionId_fkey"
    FOREIGN KEY ("documentVersionId") REFERENCES "legal_document_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "legal_document_acceptances_userId_documentVersionId_audience_key"
  ON "legal_document_acceptances"("userId", "documentVersionId", "audience");
CREATE INDEX IF NOT EXISTS "legal_document_acceptances_userId_audience_documentType_idx"
  ON "legal_document_acceptances"("userId", "audience", "documentType");
CREATE INDEX IF NOT EXISTS "legal_document_acceptances_documentVersionId_idx"
  ON "legal_document_acceptances"("documentVersionId");

CREATE TABLE IF NOT EXISTS "legal_document_audit_logs" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "documentVersionId" TEXT,
  "actorId" TEXT,
  "action" TEXT NOT NULL,
  "fromStatus" "LegalDocumentStatus",
  "toStatus" "LegalDocumentStatus",
  "detailsJson" TEXT,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legal_document_audit_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legal_document_audit_logs_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "legal_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "legal_document_audit_logs_documentVersionId_fkey"
    FOREIGN KEY ("documentVersionId") REFERENCES "legal_document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "legal_document_audit_logs_documentId_createdAt_idx"
  ON "legal_document_audit_logs"("documentId", "createdAt");
CREATE INDEX IF NOT EXISTS "legal_document_audit_logs_documentVersionId_idx"
  ON "legal_document_audit_logs"("documentVersionId");
CREATE INDEX IF NOT EXISTS "legal_document_audit_logs_action_idx"
  ON "legal_document_audit_logs"("action");

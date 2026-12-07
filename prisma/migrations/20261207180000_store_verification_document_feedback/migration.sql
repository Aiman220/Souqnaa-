-- Additive, non-destructive migration for document-level store verification,
-- rejection feedback, review history, and optimistic concurrency locks.

DO $$ BEGIN
  CREATE TYPE "VerificationDocumentType" AS ENUM (
    'ID_FRONT',
    'ID_BACK',
    'SELFIE',
    'BUSINESS_LICENSE',
    'STORE_INFO',
    'BANK_PAYMENT'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "VerificationItemStatus" AS ENUM (
    'PENDING',
    'APPROVED',
    'REJECTED',
    'RESUBMITTED'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "Seller"
  ADD COLUMN IF NOT EXISTS "rejectionReasonCode" TEXT,
  ADD COLUMN IF NOT EXISTS "correctiveInstructions" TEXT,
  ADD COLUMN IF NOT EXISTS "resubmissionEligible" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "lastReviewedByAdminId" TEXT,
  ADD COLUMN IF NOT EXISTS "lastReviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "verificationVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "SellerVerificationDocument" (
  "id" TEXT NOT NULL,
  "sellerId" TEXT NOT NULL,
  "documentType" "VerificationDocumentType" NOT NULL,
  "status" "VerificationItemStatus" NOT NULL DEFAULT 'PENDING',
  "fileUrl" TEXT,
  "storageKey" TEXT,
  "mimeType" TEXT,
  "fileSize" INTEGER,
  "checksum" TEXT,
  "rejectionReasonCode" TEXT,
  "rejectionReason" TEXT,
  "correctiveInstructions" TEXT,
  "reviewNotes" TEXT,
  "reviewedByAdminId" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "resubmissionEligible" BOOLEAN NOT NULL DEFAULT true,
  "reverificationRequired" BOOLEAN NOT NULL DEFAULT false,
  "submissionCount" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "submittedAt" TIMESTAMP(3),
  "resubmittedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SellerVerificationDocument_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SellerVerificationHistory" (
  "id" TEXT NOT NULL,
  "sellerId" TEXT NOT NULL,
  "documentId" TEXT,
  "documentType" "VerificationDocumentType",
  "action" TEXT NOT NULL,
  "previousStatus" TEXT,
  "newStatus" TEXT NOT NULL,
  "previousFileUrl" TEXT,
  "newFileUrl" TEXT,
  "rejectionReasonCode" TEXT,
  "rejectionReason" TEXT,
  "correctiveInstructions" TEXT,
  "reviewNotes" TEXT,
  "actorId" TEXT NOT NULL,
  "actorRole" TEXT NOT NULL,
  "resubmissionEligible" BOOLEAN,
  "metadata" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SellerVerificationHistory_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SellerVerificationDocument_sellerId_documentType_key"
  ON "SellerVerificationDocument"("sellerId", "documentType");

CREATE INDEX IF NOT EXISTS "SellerVerificationDocument_sellerId_idx"
  ON "SellerVerificationDocument"("sellerId");

CREATE INDEX IF NOT EXISTS "SellerVerificationDocument_status_idx"
  ON "SellerVerificationDocument"("status");

CREATE INDEX IF NOT EXISTS "SellerVerificationHistory_sellerId_createdAt_idx"
  ON "SellerVerificationHistory"("sellerId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "SellerVerificationHistory_documentId_createdAt_idx"
  ON "SellerVerificationHistory"("documentId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "SellerVerificationHistory_documentType_idx"
  ON "SellerVerificationHistory"("documentType");

DO $$ BEGIN
  ALTER TABLE "SellerVerificationDocument"
    ADD CONSTRAINT "SellerVerificationDocument_sellerId_fkey"
    FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "SellerVerificationHistory"
    ADD CONSTRAINT "SellerVerificationHistory_sellerId_fkey"
    FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "SellerVerificationHistory"
    ADD CONSTRAINT "SellerVerificationHistory_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "SellerVerificationDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

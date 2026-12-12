-- Add typed, idempotent adjustment entries to the existing financial ledger.
-- Existing financial history is retained and is not rewritten.
ALTER TYPE "FinancialTransactionType" ADD VALUE IF NOT EXISTS 'ORDER_CANCELLED';
ALTER TYPE "FinancialTransactionType" ADD VALUE IF NOT EXISTS 'FULL_REFUND_COMPLETED';
ALTER TYPE "FinancialTransactionType" ADD VALUE IF NOT EXISTS 'PARTIAL_REFUND_COMPLETED';
ALTER TYPE "FinancialTransactionType" ADD VALUE IF NOT EXISTS 'REFUND_REVERSED';

ALTER TABLE "FinancialTransaction"
  ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "FinancialTransaction_idempotencyKey_key"
  ON "FinancialTransaction"("idempotencyKey");

-- Protect the accounting payload from application updates and deletes. Nullable
-- foreign keys may still be cleared by their existing ON DELETE SET NULL rules;
-- the immutable referenceId and metadata preserve the original link.
CREATE OR REPLACE FUNCTION "guardFinancialTransactionImmutability"()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FinancialTransaction rows are append-only';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."transactionNumber" IS DISTINCT FROM OLD."transactionNumber"
    OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
    OR NEW."type" IS DISTINCT FROM OLD."type"
    OR NEW."amount" IS DISTINCT FROM OLD."amount"
    OR NEW."currency" IS DISTINCT FROM OLD."currency"
    OR NEW."direction" IS DISTINCT FROM OLD."direction"
    OR NEW."referenceId" IS DISTINCT FROM OLD."referenceId"
    OR NEW."description" IS DISTINCT FROM OLD."description"
    OR NEW."metadata" IS DISTINCT FROM OLD."metadata"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR (NEW."orderId" IS DISTINCT FROM OLD."orderId" AND NEW."orderId" IS NOT NULL)
    OR (NEW."refundRequestId" IS DISTINCT FROM OLD."refundRequestId" AND NEW."refundRequestId" IS NOT NULL)
    OR (NEW."sellerId" IS DISTINCT FROM OLD."sellerId" AND NEW."sellerId" IS NOT NULL) THEN
    RAISE EXCEPTION 'FinancialTransaction accounting payload is immutable';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "FinancialTransaction_immutable"
BEFORE UPDATE OR DELETE ON "FinancialTransaction"
FOR EACH ROW EXECUTE FUNCTION "guardFinancialTransactionImmutability"();

ALTER TABLE "RefundTaxRecord"
  ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "RefundTaxRecord_idempotencyKey_key"
  ON "RefundTaxRecord"("idempotencyKey");

CREATE OR REPLACE FUNCTION "guardRefundTaxRecordImmutability"()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'RefundTaxRecord rows are append-only';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
    OR NEW."refundId" IS DISTINCT FROM OLD."refundId"
    OR NEW."orderId" IS DISTINCT FROM OLD."orderId"
    OR NEW."sellerOrderId" IS DISTINCT FROM OLD."sellerOrderId"
    OR NEW."orderItemId" IS DISTINCT FROM OLD."orderItemId"
    OR NEW."originalTax" IS DISTINCT FROM OLD."originalTax"
    OR NEW."refundedTax" IS DISTINCT FROM OLD."refundedTax"
    OR NEW."remainingTax" IS DISTINCT FROM OLD."remainingTax"
    OR NEW."calculationReference" IS DISTINCT FROM OLD."calculationReference"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'RefundTaxRecord accounting payload is immutable';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "RefundTaxRecord_immutable"
BEFORE UPDATE OR DELETE ON "RefundTaxRecord"
FOR EACH ROW EXECUTE FUNCTION "guardRefundTaxRecordImmutability"();

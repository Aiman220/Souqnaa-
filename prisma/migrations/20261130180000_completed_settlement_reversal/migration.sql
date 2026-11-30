-- Completed settlement reversals are append-only compensating entries.
-- This migration is additive. It does not rewrite historical financial values.

ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'OUTSTANDING_PAYMENT_REVERSAL';
ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'SETTLEMENT_REVERSAL_LIABILITY';
ALTER TYPE "ReserveStatus" ADD VALUE IF NOT EXISTS 'REVERSED';

CREATE TABLE "SettlementReversal" (
  "id" TEXT NOT NULL,
  "settlementId" TEXT NOT NULL,
  "sellerId" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "payoutDebited" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "payoutLiability" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "debtRestored" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "reserveReversed" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SettlementReversal_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "SellerTransaction"
  ADD COLUMN "settlementId" TEXT,
  ADD COLUMN "settlementReversalId" TEXT,
  ADD COLUMN "reversalOfTransactionId" TEXT;
ALTER TABLE "SellerOutstanding" ADD COLUMN "settlementReversalId" TEXT;
ALTER TABLE "SellerReserveAllocation"
  ADD COLUMN "settlementReversalId" TEXT,
  ADD COLUMN "reversalOfAllocationId" TEXT;
ALTER TABLE "DebtRecoveryAllocation"
  ADD COLUMN "settlementReversalId" TEXT,
  ADD COLUMN "reversalOfAllocationId" TEXT;

CREATE UNIQUE INDEX "SettlementReversal_settlementId_key" ON "SettlementReversal"("settlementId");
CREATE UNIQUE INDEX "SettlementReversal_idempotencyKey_key" ON "SettlementReversal"("idempotencyKey");
CREATE UNIQUE INDEX "SellerOutstanding_settlementReversalId_key" ON "SellerOutstanding"("settlementReversalId");
CREATE UNIQUE INDEX "SellerReserveAllocation_reversalOfAllocationId_key" ON "SellerReserveAllocation"("reversalOfAllocationId");
CREATE UNIQUE INDEX "DebtRecoveryAllocation_reversalOfAllocationId_key" ON "DebtRecoveryAllocation"("reversalOfAllocationId");
CREATE INDEX "SellerTransaction_settlementId_idx" ON "SellerTransaction"("settlementId");
CREATE INDEX "SellerTransaction_settlementReversalId_idx" ON "SellerTransaction"("settlementReversalId");
CREATE INDEX "SellerTransaction_reversalOfTransactionId_idx" ON "SellerTransaction"("reversalOfTransactionId");
CREATE INDEX "SellerReserveAllocation_settlementReversalId_idx" ON "SellerReserveAllocation"("settlementReversalId");
CREATE INDEX "DebtRecoveryAllocation_settlementReversalId_idx" ON "DebtRecoveryAllocation"("settlementReversalId");

ALTER TABLE "SettlementReversal"
  ADD CONSTRAINT "SettlementReversal_settlementId_fkey"
    FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "SettlementReversal_sellerId_fkey"
    FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SellerTransaction"
  ADD CONSTRAINT "SellerTransaction_settlementId_fkey"
    FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "SellerTransaction_settlementReversalId_fkey"
    FOREIGN KEY ("settlementReversalId") REFERENCES "SettlementReversal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "SellerTransaction_reversalOfTransactionId_fkey"
    FOREIGN KEY ("reversalOfTransactionId") REFERENCES "SellerTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SellerOutstanding"
  ADD CONSTRAINT "SellerOutstanding_settlementReversalId_fkey"
    FOREIGN KEY ("settlementReversalId") REFERENCES "SettlementReversal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SellerReserveAllocation"
  ADD CONSTRAINT "SellerReserveAllocation_settlementReversalId_fkey"
    FOREIGN KEY ("settlementReversalId") REFERENCES "SettlementReversal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "SellerReserveAllocation_reversalOfAllocationId_fkey"
    FOREIGN KEY ("reversalOfAllocationId") REFERENCES "SellerReserveAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DebtRecoveryAllocation"
  ADD CONSTRAINT "DebtRecoveryAllocation_settlementReversalId_fkey"
    FOREIGN KEY ("settlementReversalId") REFERENCES "SettlementReversal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "DebtRecoveryAllocation_reversalOfAllocationId_fkey"
    FOREIGN KEY ("reversalOfAllocationId") REFERENCES "DebtRecoveryAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Protect settlement-origin and compensating ledger rows from later edits.
CREATE FUNCTION prevent_settlement_ledger_rewrite() RETURNS trigger AS $$
BEGIN
  IF OLD."settlementId" IS NOT NULL OR OLD."settlementReversalId" IS NOT NULL
     OR (OLD."referenceId" IS NOT NULL AND EXISTS (SELECT 1 FROM "Settlement" s WHERE s."id" = OLD."referenceId")) THEN
    RAISE EXCEPTION 'settlement ledger rows are immutable; append a compensating entry';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "SellerTransaction_settlement_immutable"
  BEFORE UPDATE OR DELETE ON "SellerTransaction"
  FOR EACH ROW EXECUTE FUNCTION prevent_settlement_ledger_rewrite();

CREATE FUNCTION prevent_settlement_reversal_rewrite() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'settlement reversal records are immutable';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "SettlementReversal_immutable"
  BEFORE UPDATE OR DELETE ON "SettlementReversal"
  FOR EACH ROW EXECUTE FUNCTION prevent_settlement_reversal_rewrite();

CREATE FUNCTION protect_reserve_compensation() RETURNS trigger AS $$
BEGIN
  IF OLD."settlementReversalId" IS NOT NULL THEN
    RAISE EXCEPTION 'reserve compensation entries are immutable';
  END IF;
  IF OLD."settlementId" IS NOT NULL AND
     NOT (TG_OP = 'UPDATE' AND OLD."status" IN ('RESERVED', 'EXTENDED', 'DISPUTED')
          AND NEW."status" = 'REVERSED'
          AND (to_jsonb(NEW) - 'status' - 'updatedAt') = (to_jsonb(OLD) - 'status' - 'updatedAt')) THEN
    RAISE EXCEPTION 'settlement reserve allocations are immutable except for the REVERSED lifecycle status';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "SellerReserveAllocation_settlement_immutable"
  BEFORE UPDATE OR DELETE ON "SellerReserveAllocation"
  FOR EACH ROW EXECUTE FUNCTION protect_reserve_compensation();

CREATE FUNCTION prevent_settlement_debt_allocation_rewrite() RETURNS trigger AS $$
BEGIN
  IF OLD."settlementId" IS NOT NULL OR OLD."settlementReversalId" IS NOT NULL THEN
    RAISE EXCEPTION 'settlement debt allocation rows are immutable';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "DebtRecoveryAllocation_settlement_immutable"
  BEFORE UPDATE OR DELETE ON "DebtRecoveryAllocation"
  FOR EACH ROW EXECUTE FUNCTION prevent_settlement_debt_allocation_rewrite();

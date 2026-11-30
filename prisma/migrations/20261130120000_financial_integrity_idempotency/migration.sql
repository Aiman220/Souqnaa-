-- Financial-integrity constraints. New references are nullable so legacy rows
-- remain untouched and may continue to use the documented legacy lookup path.
-- Stop before DDL if a seller order has already been linked to multiple settlements.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "public"."SettlementItem"
    WHERE "sellerOrderId" IS NOT NULL
    GROUP BY "sellerOrderId"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add settlement item uniqueness: duplicate sellerOrderId values exist';
  END IF;
END $$;

ALTER TABLE "public"."SellerReserveAllocation"
  ADD COLUMN "originatingSellerOrderId" TEXT,
  ADD COLUMN "idempotencyKey" TEXT;

ALTER TABLE "public"."SellerTransaction"
  ADD COLUMN "idempotencyKey" TEXT;

ALTER TABLE "public"."DebtRecoveryAllocation"
  ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "SellerReserveAllocation_originatingSellerOrderId_key"
  ON "public"."SellerReserveAllocation"("originatingSellerOrderId");
CREATE UNIQUE INDEX "SellerReserveAllocation_idempotencyKey_key"
  ON "public"."SellerReserveAllocation"("idempotencyKey");
CREATE UNIQUE INDEX "SellerTransaction_idempotencyKey_key"
  ON "public"."SellerTransaction"("idempotencyKey");
CREATE UNIQUE INDEX "DebtRecoveryAllocation_idempotencyKey_key"
  ON "public"."DebtRecoveryAllocation"("idempotencyKey");
CREATE UNIQUE INDEX "SettlementItem_sellerOrderId_key"
  ON "public"."SettlementItem"("sellerOrderId");

ALTER TABLE "public"."SellerReserveAllocation"
  ADD CONSTRAINT "SellerReserveAllocation_originatingSellerOrderId_fkey"
  FOREIGN KEY ("originatingSellerOrderId")
  REFERENCES "public"."SellerOrder"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

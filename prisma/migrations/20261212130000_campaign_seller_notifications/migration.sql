-- Durable seller campaign notification outbox and recipient snapshots.
ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "sellerNotificationTargeting" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);

ALTER TABLE "FlashSaleCampaign"
  ADD COLUMN IF NOT EXISTS "sellerNotificationTargeting" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "Governorate" (
  "id" TEXT NOT NULL,
  "countryId" TEXT NOT NULL,
  "code" TEXT,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Governorate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Governorate_countryId_fkey" FOREIGN KEY ("countryId") REFERENCES "Country"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "City" ADD COLUMN IF NOT EXISTS "governorateId" TEXT;
DO $$ BEGIN
  ALTER TABLE "City" ADD CONSTRAINT "City_governorateId_fkey"
    FOREIGN KEY ("governorateId") REFERENCES "Governorate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "Governorate_countryId_code_key" ON "Governorate"("countryId", "code");
CREATE INDEX IF NOT EXISTS "Governorate_countryId_isActive_idx" ON "Governorate"("countryId", "isActive");
CREATE INDEX IF NOT EXISTS "City_governorateId_idx" ON "City"("governorateId");

CREATE TABLE IF NOT EXISTS "CampaignNotificationEvent" (
  "id" TEXT NOT NULL,
  "campaignId" TEXT,
  "flashSaleCampaignId" TEXT,
  "parentEventId" TEXT,
  "entityType" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "scheduledAt" TIMESTAMP(3) NOT NULL,
  "publishedAt" TIMESTAMP(3),
  "createdBy" TEXT,
  "targeting" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "targetingCursor" TEXT,
  "claimToken" TEXT,
  "claimedAt" TIMESTAMP(3),
  "targetedCount" INTEGER NOT NULL DEFAULT 0,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "notificationCreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampaignNotificationEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CampaignNotificationEvent_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampaignNotificationEvent_flashSaleCampaignId_fkey" FOREIGN KEY ("flashSaleCampaignId") REFERENCES "FlashSaleCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampaignNotificationEvent_parentEventId_fkey" FOREIGN KEY ("parentEventId") REFERENCES "CampaignNotificationEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "CampaignNotificationEvent_entity_check" CHECK (num_nonnulls("campaignId", "flashSaleCampaignId") = 1)
);

CREATE TABLE IF NOT EXISTS "CampaignNotificationRecipient" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "sellerId" TEXT NOT NULL,
  "notificationId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampaignNotificationRecipient_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CampaignNotificationRecipient_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "CampaignNotificationEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampaignNotificationRecipient_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampaignNotificationRecipient_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "CampaignNotificationEvent_eventKey_key"
  ON "CampaignNotificationEvent"("eventKey");
CREATE INDEX IF NOT EXISTS "CampaignNotificationEvent_campaignId_createdAt_idx"
  ON "CampaignNotificationEvent"("campaignId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "CampaignNotificationEvent_flashSaleCampaignId_createdAt_idx"
  ON "CampaignNotificationEvent"("flashSaleCampaignId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "CampaignNotificationEvent_status_scheduledAt_idx"
  ON "CampaignNotificationEvent"("status", "scheduledAt");
CREATE INDEX IF NOT EXISTS "CampaignNotificationEvent_parentEventId_idx"
  ON "CampaignNotificationEvent"("parentEventId");
CREATE UNIQUE INDEX IF NOT EXISTS "CampaignNotificationRecipient_notificationId_key"
  ON "CampaignNotificationRecipient"("notificationId");
CREATE UNIQUE INDEX IF NOT EXISTS "CampaignNotificationRecipient_eventId_sellerId_key"
  ON "CampaignNotificationRecipient"("eventId", "sellerId");
CREATE INDEX IF NOT EXISTS "CampaignNotificationRecipient_sellerId_createdAt_idx"
  ON "CampaignNotificationRecipient"("sellerId", "createdAt" DESC);

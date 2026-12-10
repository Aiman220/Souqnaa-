-- CreateTable: otp_challenges & sms_delivery_logs (OTP hashing + SMS failover telemetry)
-- NOTE: Prepared for staging/production review only; NOT applied to production automatically.

CREATE TABLE IF NOT EXISTS "otp_challenges" (
    "id" TEXT NOT NULL,
    "challengeKey" TEXT NOT NULL,
    "targetHash" TEXT NOT NULL,
    "maskedTarget" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'SMS',
    "purpose" TEXT NOT NULL DEFAULT 'verification',
    "carrier" TEXT,
    "otpHash" TEXT NOT NULL,
    "otpSalt" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "activeProvider" TEXT,
    "lastIdempotencyKey" TEXT,
    "correlationId" TEXT,
    "requestIpHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resendAvailableAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "invalidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "sms_delivery_logs" (
    "id" TEXT NOT NULL,
    "challengeId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "correlationId" TEXT,
    "recipientMasked" TEXT NOT NULL,
    "recipientHash" TEXT NOT NULL,
    "carrier" TEXT NOT NULL DEFAULT 'OTHER',
    "purpose" TEXT NOT NULL DEFAULT 'OTP',
    "primaryProvider" TEXT NOT NULL DEFAULT 'ALAWAEL',
    "selectedProvider" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "providerAttemptNumber" INTEGER NOT NULL DEFAULT 1,
    "failoverTriggered" BOOLEAN NOT NULL DEFAULT false,
    "failoverFrom" TEXT,
    "failoverReason" TEXT,
    "providerAccepted" BOOLEAN,
    "deliveryState" TEXT NOT NULL DEFAULT 'PENDING',
    "rawProviderStatus" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "latencyMs" INTEGER,
    "costAmount" DECIMAL(12,6),
    "costCurrency" TEXT DEFAULT 'USD',
    "segments" INTEGER NOT NULL DEFAULT 1,
    "webhookSignatureValid" BOOLEAN,
    "lastWebhookAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_delivery_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sms_delivery_logs_idempotencyKey_key" ON "sms_delivery_logs"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "otp_challenges_challengeKey_status_idx" ON "otp_challenges"("challengeKey", "status");
CREATE INDEX IF NOT EXISTS "otp_challenges_targetHash_purpose_idx" ON "otp_challenges"("targetHash", "purpose");
CREATE INDEX IF NOT EXISTS "otp_challenges_expiresAt_idx" ON "otp_challenges"("expiresAt");
CREATE INDEX IF NOT EXISTS "otp_challenges_createdAt_idx" ON "otp_challenges"("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "sms_delivery_logs_challengeId_idx" ON "sms_delivery_logs"("challengeId");
CREATE INDEX IF NOT EXISTS "sms_delivery_logs_selectedProvider_providerMessageId_idx" ON "sms_delivery_logs"("selectedProvider", "providerMessageId");
CREATE INDEX IF NOT EXISTS "sms_delivery_logs_recipientHash_createdAt_idx" ON "sms_delivery_logs"("recipientHash", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "sms_delivery_logs_deliveryState_idx" ON "sms_delivery_logs"("deliveryState");
CREATE INDEX IF NOT EXISTS "sms_delivery_logs_carrier_idx" ON "sms_delivery_logs"("carrier");
CREATE INDEX IF NOT EXISTS "sms_delivery_logs_createdAt_idx" ON "sms_delivery_logs"("createdAt" DESC);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'sms_delivery_logs_challengeId_fkey'
    ) THEN
        ALTER TABLE "sms_delivery_logs"
        ADD CONSTRAINT "sms_delivery_logs_challengeId_fkey"
        FOREIGN KEY ("challengeId") REFERENCES "otp_challenges"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

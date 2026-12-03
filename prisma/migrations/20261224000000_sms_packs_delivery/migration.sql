-- باقات SMS + تقارير التوصيل + STOP (2026-12-03) - idempotent
ALTER TABLE "platform_settings" ADD COLUMN IF NOT EXISTS "smsPacks" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "subscription_orders" ADD COLUMN IF NOT EXISTS "smsPackId" TEXT;
ALTER TABLE "subscription_orders" ADD COLUMN IF NOT EXISTS "smsPackMessages" INTEGER;

ALTER TABLE "sms_messages" ADD COLUMN IF NOT EXISTS "errorCode" TEXT;
ALTER TABLE "sms_messages" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "sms_messages_providerId_idx" ON "sms_messages"("providerId");

CREATE TABLE IF NOT EXISTS "sms_opt_outs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sms_opt_outs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "sms_opt_outs_tenantId_phone_key" ON "sms_opt_outs"("tenantId", "phone");

-- رسايل SMS التلقائية من الخدمات التانية (حجز، منيو، متجر، تذاكر، كارت ولاء) - 2026-12-03
CREATE TABLE IF NOT EXISTS "sms_auto_settings" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "lang" TEXT NOT NULL DEFAULT 'en',
  "rules" JSONB NOT NULL DEFAULT '{}',
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "sms_auto_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "sms_auto_settings_tenantId_key" ON "sms_auto_settings"("tenantId");

ALTER TABLE "sms_messages" ADD COLUMN IF NOT EXISTS "autoEvent" TEXT;
ALTER TABLE "sms_messages" ADD COLUMN IF NOT EXISTS "autoRef" TEXT;
CREATE INDEX IF NOT EXISTS "sms_messages_tenantId_autoEvent_autoRef_idx" ON "sms_messages"("tenantId", "autoEvent", "autoRef");

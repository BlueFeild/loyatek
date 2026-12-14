-- تصميم الخدمات الجديد (2026-12-15): مكتبة وسائط واتساب + الأزرار المضغوطة + تدفقات تسجيل الدخول
-- + طلبات اسم المرسل + أكواد SMS. آمن لو اتشغّل مرتين.
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "clickedButton" TEXT;
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "clickedAt" TIMESTAMP(3);

ALTER TABLE "wa_login_codes" ADD COLUMN IF NOT EXISTS "purpose" TEXT NOT NULL DEFAULT 'login';
UPDATE "wa_login_codes" SET "purpose" = 'booking' WHERE "source" = 'booking' AND "purpose" = 'login';
ALTER TABLE "wa_login_settings" ADD COLUMN IF NOT EXISTS "flows" TEXT[] DEFAULT ARRAY['login', 'reset_password']::TEXT[];

CREATE TABLE IF NOT EXISTS "whatsapp_media" (
  "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "kind" TEXT NOT NULL, "name" TEXT NOT NULL, "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL, "data" BYTEA NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_media_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "whatsapp_media_tenantId_createdAt_idx" ON "whatsapp_media"("tenantId", "createdAt");

CREATE TABLE IF NOT EXISTS "sms_sender_requests" (
  "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "name" TEXT NOT NULL, "companyName" TEXT NOT NULL, "crNumber" TEXT NOT NULL,
  "phone" TEXT, "usage" TEXT NOT NULL DEFAULT 'both', "document" BYTEA, "docMime" TEXT, "docName" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING', "note" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "reviewedAt" TIMESTAMP(3),
  CONSTRAINT "sms_sender_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "sms_sender_requests_tenantId_createdAt_idx" ON "sms_sender_requests"("tenantId", "createdAt");
CREATE INDEX IF NOT EXISTS "sms_sender_requests_status_idx" ON "sms_sender_requests"("status");

CREATE TABLE IF NOT EXISTS "sms_otp_codes" (
  "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "phone" TEXT NOT NULL, "purpose" TEXT NOT NULL DEFAULT 'confirm_account',
  "codeHash" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "attempts" INTEGER NOT NULL DEFAULT 0, "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sms_otp_codes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "sms_otp_codes_tenantId_phone_createdAt_idx" ON "sms_otp_codes"("tenantId", "phone", "createdAt");

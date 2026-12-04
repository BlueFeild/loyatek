-- الدخول بالواتساب: كود بالـ SMS لو الواتساب فشل + تقرير + قايمة أرقام ممنوعة (idempotent)
ALTER TABLE "wa_login_settings" ADD COLUMN IF NOT EXISTS "smsFallback" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "wa_login_codes" ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT 'whatsapp';

CREATE TABLE IF NOT EXISTS "wa_login_blocks" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "wa_login_blocks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "wa_login_blocks_tenantId_phone_key" ON "wa_login_blocks"("tenantId", "phone");

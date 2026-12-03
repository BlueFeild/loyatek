-- التذاكر: عنوان/خريطة للعرض + إعدادات رسايل الواتساب وتعديل العميل لتذكرته (idempotent)
ALTER TABLE "seat_events" ADD COLUMN IF NOT EXISTS "address" TEXT;
ALTER TABLE "seat_events" ADD COLUMN IF NOT EXISTS "mapUrl" TEXT;

ALTER TABLE "seat_settings" ADD COLUMN IF NOT EXISTS "waNotify" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "seat_settings" ADD COLUMN IF NOT EXISTS "waTemplateLang" TEXT NOT NULL DEFAULT 'en';
ALTER TABLE "seat_settings" ADD COLUMN IF NOT EXISTS "customerCanCancel" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "seat_settings" ADD COLUMN IF NOT EXISTS "cancelHours" INTEGER NOT NULL DEFAULT 24;
ALTER TABLE "seat_settings" ADD COLUMN IF NOT EXISTS "allowTransfer" BOOLEAN NOT NULL DEFAULT false;

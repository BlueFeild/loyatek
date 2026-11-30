-- مواعيد بالدقيقة + مدة الحجز + لينك العميل لتعديل/إلغاء الحجز + عنوان وخريطة (2026-11-30)
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "minute" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "durationMin" INTEGER;

-- نفس المورد + نفس البداية بالظبط مايتحجزش مرتين (التداخل الجزئي بيتمنع في الكود بقفل لكل مورد/يوم)
DROP INDEX IF EXISTS "bookings_resource_slot_active_key";
CREATE UNIQUE INDEX IF NOT EXISTS "bookings_resource_start_active_key"
  ON "bookings"("resourceId", "date", "hour", "minute") WHERE "status" <> 'CANCELLED';

ALTER TABLE "booking_settings" ADD COLUMN IF NOT EXISTS "address" TEXT;
ALTER TABLE "booking_settings" ADD COLUMN IF NOT EXISTS "mapUrl" TEXT;
ALTER TABLE "booking_settings" ADD COLUMN IF NOT EXISTS "customerCanChange" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "booking_settings" ADD COLUMN IF NOT EXISTS "customerChangeHours" INTEGER NOT NULL DEFAULT 2;

-- الصفحات اللي بتطلب كود الواتساب (بدل سويتش الحجز لوحده)
ALTER TABLE "wa_login_settings" ADD COLUMN IF NOT EXISTS "requirePages" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- اللي كان مشغّل "صفحة الحجز" → booking في القايمة (مرة واحدة، من غير تكرار)
UPDATE "wa_login_settings"
SET "requirePages" = array_append("requirePages", 'booking')
WHERE "requireOnBooking" = true AND NOT ('booking' = ANY("requirePages"));

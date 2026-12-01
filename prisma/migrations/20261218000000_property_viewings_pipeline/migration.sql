-- كتالوج العقارات (2026-12-01): تنبيه واتساب للوكيل، مراحل الاستفسار + ملاحظات، حجز معاينة
ALTER TABLE "property_settings" ADD COLUMN IF NOT EXISTS "alertWhatsapp" TEXT;
ALTER TABLE "property_settings" ADD COLUMN IF NOT EXISTS "waTemplateLang" TEXT NOT NULL DEFAULT 'en';
ALTER TABLE "property_settings" ADD COLUMN IF NOT EXISTS "viewingsEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "property_settings" ADD COLUMN IF NOT EXISTS "viewingHours" JSONB;
ALTER TABLE "property_settings" ADD COLUMN IF NOT EXISTS "viewingSlotMin" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "property_settings" ADD COLUMN IF NOT EXISTS "timezone" TEXT;

ALTER TABLE "property_inquiries" ADD COLUMN IF NOT EXISTS "notes" TEXT;
ALTER TABLE "property_inquiries" ADD COLUMN IF NOT EXISTS "statusChangedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "property_viewings" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "listingId" TEXT NOT NULL,
  "inquiryId" TEXT,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "email" TEXT,
  "date" DATE NOT NULL,
  "time" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "note" TEXT,
  "waConfirmedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "property_viewings_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "property_viewings_tenantId_date_idx" ON "property_viewings"("tenantId", "date");
CREATE INDEX IF NOT EXISTS "property_viewings_listingId_date_time_idx" ON "property_viewings"("listingId", "date", "time");
-- ميعاد واحد نشط لكل عقار في نفس اليوم والوقت (اتنين بيحجزوا في نفس اللحظة = واحد بس يكسب)
CREATE UNIQUE INDEX IF NOT EXISTS "property_viewings_active_slot_key" ON "property_viewings"("listingId", "date", "time") WHERE "status" IN ('REQUESTED', 'CONFIRMED');

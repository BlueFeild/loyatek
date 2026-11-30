-- المنيو: اختيارات الصنف (الحجم/الإضافات) + "خلص" + مواعيد الطلبات وإيقاف مؤقت (2026-12-01)
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "options" JSONB;
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "soldOut" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "soldOutUntil" TIMESTAMP(3);
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "options" JSONB;
ALTER TABLE "catalog_settings" ADD COLUMN IF NOT EXISTS "openingHours" JSONB;
ALTER TABLE "catalog_settings" ADD COLUMN IF NOT EXISTS "ordersPausedUntil" TIMESTAMP(3);
ALTER TABLE "catalog_settings" ADD COLUMN IF NOT EXISTS "timezone" TEXT;

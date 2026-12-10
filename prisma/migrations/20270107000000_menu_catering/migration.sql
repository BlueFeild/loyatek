-- الكاترينج والبوفيه (إضافة مدفوعة للمنيو) - idempotent
ALTER TABLE "catalog_settings" ADD COLUMN IF NOT EXISTS "cateringVisible" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "menu_categories" ADD COLUMN IF NOT EXISTS "isCatering" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "menu_categories" ADD COLUMN IF NOT EXISTS "hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "catering" JSONB;
ALTER TABLE "catalog_orders" ADD COLUMN IF NOT EXISTS "isCatering" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "catalog_orders" ADD COLUMN IF NOT EXISTS "eventAt" TIMESTAMP(3);
ALTER TABLE "catalog_orders" ADD COLUMN IF NOT EXISTS "people" INTEGER;
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "people" INTEGER;

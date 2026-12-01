-- المتجر (2026-12-01): رسايل واتساب للعميل + تنبيه التاجر
ALTER TABLE "store_settings" ADD COLUMN IF NOT EXISTS "waNotify" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "store_settings" ADD COLUMN IF NOT EXISTS "waTemplateLang" TEXT NOT NULL DEFAULT 'en';
ALTER TABLE "store_settings" ADD COLUMN IF NOT EXISTS "merchantWhatsapp" TEXT;

ALTER TABLE "store_orders" ADD COLUMN IF NOT EXISTS "waReceivedAt" TIMESTAMP(3);
ALTER TABLE "store_orders" ADD COLUMN IF NOT EXISTS "waShippedAt" TIMESTAMP(3);
ALTER TABLE "store_orders" ADD COLUMN IF NOT EXISTS "waDeliveredAt" TIMESTAMP(3);

-- الطلبات القديمة: مانبعتلهاش رسايل بأثر رجعي
UPDATE "store_orders" SET "waReceivedAt" = "createdAt" WHERE "waReceivedAt" IS NULL;
UPDATE "store_orders" SET "waShippedAt" = "updatedAt" WHERE "waShippedAt" IS NULL AND "status" IN ('SHIPPED', 'DELIVERED');
UPDATE "store_orders" SET "waDeliveredAt" = "updatedAt" WHERE "waDeliveredAt" IS NULL AND "status" = 'DELIVERED';

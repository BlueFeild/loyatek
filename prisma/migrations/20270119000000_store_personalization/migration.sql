-- تخصيص منتجات المتجر (2026-12-20): حقول نص / صور يملاها العميل + جدول صور العميل

ALTER TABLE "store_products" ADD COLUMN IF NOT EXISTS "personalization" JSONB;

CREATE TABLE IF NOT EXISTS "store_order_uploads" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_order_uploads_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "store_order_uploads_tenantId_orderId_idx" ON "store_order_uploads"("tenantId", "orderId");
CREATE INDEX IF NOT EXISTS "store_order_uploads_orderId_createdAt_idx" ON "store_order_uploads"("orderId", "createdAt");

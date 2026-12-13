-- المتجر: اسم عربي للخصائص والقيم + رمز قصير للقيمة (للـ SKU) + دليل المقاسات
ALTER TABLE "store_attributes" ADD COLUMN IF NOT EXISTS "nameAr" TEXT;
ALTER TABLE "store_attribute_terms" ADD COLUMN IF NOT EXISTS "nameAr" TEXT;
ALTER TABLE "store_attribute_terms" ADD COLUMN IF NOT EXISTS "code" TEXT;
ALTER TABLE "store_products" ADD COLUMN IF NOT EXISTS "sizeGuideId" TEXT;

CREATE TABLE IF NOT EXISTS "store_size_guides" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "nameAr" TEXT,
  "unit" TEXT NOT NULL DEFAULT 'cm',
  "columns" JSONB NOT NULL,
  "rows" JSONB NOT NULL,
  "note" TEXT,
  "noteAr" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "store_size_guides_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "store_size_guides_tenantId_idx" ON "store_size_guides"("tenantId");

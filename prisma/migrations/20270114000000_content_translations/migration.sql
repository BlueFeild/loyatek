-- المحتوى بلغتين: ترجمة كل نص كتبه التاجر (منيو/حجز/عقارات/موقع) في جدول واحد لكل الخدمات
CREATE TABLE IF NOT EXISTS "content_translations" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "lang" TEXT NOT NULL,
  "sourceHash" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_translations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "content_translations_tenantId_lang_sourceHash_key" ON "content_translations"("tenantId", "lang", "sourceHash");

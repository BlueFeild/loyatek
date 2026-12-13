-- هوية البراند في استوديو الذكاء الاصطناعي: الجمهور المستهدف + الكلمات المفتاحية
ALTER TABLE "ai_brand_profiles" ADD COLUMN IF NOT EXISTS "audience" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ai_brand_profiles" ADD COLUMN IF NOT EXISTS "keywords" TEXT NOT NULL DEFAULT '';

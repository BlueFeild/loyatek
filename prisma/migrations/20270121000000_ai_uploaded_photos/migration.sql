-- "صوري المرفوعة" في استوديو الذكاء الاصطناعي: كل صورة بتترفع بتفضل موجودة باسمها ويختار منها في أي تصميم
ALTER TABLE "ai_assets" ADD COLUMN IF NOT EXISTS "name" TEXT;

-- الصور اللي اترفعت مع تصاميم قبل كده تظهر في المكتبة من أول يوم
-- (name فاضي = اتحفظت قبل التحديث. التشغيل مرة تانية مايرجّعش صورة التاجر شالها، لأن الشيل بيكتب name)
UPDATE "ai_assets" SET "kind" = 'upload', "name" = '' WHERE "kind" = 'reference' AND "name" IS NULL;

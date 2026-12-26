-- سعر تحويل ثابت لكل شركة: الأسعار متخزنة بالدولار، فلما سعر الصرف كان بيتحرك كان السعر اللي التاجر كتبه بيتغيّر.
-- الشركات الموجودة بتتثبّت على السعر الشغال دلوقتي (اليدوي > التلقائي > الاحتياطي)، فمفيش رقم بيتغيّر وقت التحديث.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "displayRate" DECIMAL(24,12);

UPDATE "tenants" t
SET "displayRate" = r.rate
FROM (
  SELECT f.code,
         COALESCE(
           (SELECT CASE WHEN e."manualRate" > 0 THEN e."manualRate" WHEN e."autoRate" > 0 THEN e."autoRate" END FROM "exchange_rates" e WHERE e."currency" = f.code),
           f.fallback
         ) AS rate
  FROM (VALUES ('QAR', 3.64), ('AED', 3.6725), ('SAR', 3.75), ('KWD', 0.3075), ('BHD', 0.376), ('OMR', 0.3845), ('JOD', 0.709), ('EGP', 48.5), ('EUR', 0.92), ('GBP', 0.79)) AS f(code, fallback)
) r
WHERE t."displayCurrency" = r.code AND t."displayRate" IS NULL;

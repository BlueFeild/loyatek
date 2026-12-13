-- استوديو بطاقات الولاء (2026-12-13): شكل البطاقة + المستويات + رمز العضوية + الموافقة على الشروط.
-- آمن لو اتشغّل مرتين.
ALTER TABLE "wallet_settings" ADD COLUMN IF NOT EXISTS "studio" JSONB;
ALTER TABLE "wallet_settings" ADD COLUMN IF NOT EXISTS "codeSeq" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "wallet_customers" ADD COLUMN IF NOT EXISTS "displayCode" TEXT;
ALTER TABLE "wallet_customers" ADD COLUMN IF NOT EXISTS "lifetimePoints" INTEGER;
ALTER TABLE "wallet_customers" ADD COLUMN IF NOT EXISTS "manualTierId" TEXT;
ALTER TABLE "wallet_customers" ADD COLUMN IF NOT EXISTS "consentAt" TIMESTAMP(3);

-- إجمالي ما جمعه العميل = أكبر رقم بين رصيده الحالي ومجموع حركاته الموجبة
UPDATE "wallet_customers" c
SET "lifetimePoints" = GREATEST(c."balance", COALESCE((SELECT SUM(e."delta") FROM "wallet_events" e WHERE e."customerId" = c."id" AND e."delta" > 0), 0), 0)
WHERE c."lifetimePoints" IS NULL;
ALTER TABLE "wallet_customers" ALTER COLUMN "lifetimePoints" SET DEFAULT 0;
ALTER TABLE "wallet_customers" ALTER COLUMN "lifetimePoints" SET NOT NULL;

-- المستوى اللي التاجر كان محدده بإيده يفضل محفوظ (مرة واحدة: بس للي لسه من غير رمز)
UPDATE "wallet_customers" SET "manualTierId" = CASE "tier"::text WHEN 'GOLD_VIP' THEN 'gold' WHEN 'PLATINUM' THEN 'vip' END
WHERE "displayCode" IS NULL AND "manualTierId" IS NULL AND "tier"::text <> 'SILVER';

-- رمز عضوية قصير لكل عميل موجود: VIP-10001, VIP-10002 ... بترتيب الاشتراك
WITH numbered AS (
  SELECT c."id", COALESCE(s."codeSeq", 0) + ROW_NUMBER() OVER (PARTITION BY c."tenantId" ORDER BY c."createdAt", c."id") AS n
  FROM "wallet_customers" c LEFT JOIN "wallet_settings" s ON s."tenantId" = c."tenantId"
  WHERE c."displayCode" IS NULL
)
UPDATE "wallet_customers" c SET "displayCode" = 'VIP-' || (10000 + numbered.n)::text FROM numbered WHERE numbered."id" = c."id";

UPDATE "wallet_settings" s SET "codeSeq" = GREATEST(s."codeSeq", (SELECT COUNT(*)::int FROM "wallet_customers" c WHERE c."tenantId" = s."tenantId"))
WHERE s."codeSeq" = 0;

CREATE UNIQUE INDEX IF NOT EXISTS "wallet_customers_tenantId_displayCode_key" ON "wallet_customers"("tenantId", "displayCode");

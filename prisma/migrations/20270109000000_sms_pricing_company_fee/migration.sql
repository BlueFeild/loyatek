-- أسعار الـ SMS حسب الدولة (تكلفة + هامش) + رسوم الشركة الإضافية مع كل تجديد
ALTER TABLE "platform_settings" ADD COLUMN IF NOT EXISTS "smsRates" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "platform_settings" ADD COLUMN IF NOT EXISTS "smsMarginPct" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "platform_settings" ADD COLUMN IF NOT EXISTS "smsMonthlyIncluded" INTEGER NOT NULL DEFAULT 20;
ALTER TABLE "platform_settings" ADD COLUMN IF NOT EXISTS "extraCompanyMultiPct" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "platform_settings" ADD COLUMN IF NOT EXISTS "extraCompanyFullPct" INTEGER NOT NULL DEFAULT 20;
ALTER TABLE "sms_settings" ADD COLUMN IF NOT EXISTS "homeCountry" TEXT;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "isExtraCompany" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "companyFeePaidUntil" TIMESTAMP(3);
ALTER TABLE "subscription_orders" ADD COLUMN IF NOT EXISTS "companyFeeAmount" DECIMAL(18,6);

-- الشركات الإضافية اللي اتدفعت قبل كده (مش المجانية): مدفوعة لآخر مدة الطلب الأصلي
UPDATE "tenants" t
SET "isExtraCompany" = true,
    "companyFeePaidUntil" = COALESCE(t."companyFeePaidUntil", o."updatedAt" + CASE WHEN o."billingCycle" = 'yearly' THEN INTERVAL '1 year' ELSE INTERVAL '1 month' END)
FROM "company_memberships" m
JOIN "users" u ON u."id" = m."ownerUserId"
JOIN "subscription_orders" o ON o."tenantId" = u."tenantId" AND o."orderType" = 'EXTRA_COMPANY' AND o."status" = 'ACTIVATED'
WHERE m."tenantId" = t."id" AND o."extraCompanyName" = t."name" AND t."isPlatformOwner" = false AND t."isExtraCompany" = false;

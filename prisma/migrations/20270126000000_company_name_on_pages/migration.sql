-- الصفحات اللي صاحبها ما كتبش اسم نشاطه: اسم الشركة بدل "My Business" / "My Restaurant". الأسماء المكتوبة ماتتلمسش.
UPDATE "booking_settings" s SET "brandName" = left(btrim(t."name"), 80) FROM "tenants" t WHERE t."id" = s."tenantId" AND s."brandName" = 'My Business' AND btrim(t."name") <> '';
UPDATE "catalog_settings" s SET "brandName" = left(btrim(t."name"), 80) FROM "tenants" t WHERE t."id" = s."tenantId" AND s."brandName" = 'My Restaurant' AND btrim(t."name") <> '';
UPDATE "linktree_settings" s SET "displayName" = left(btrim(t."name"), 80) FROM "tenants" t WHERE t."id" = s."tenantId" AND s."displayName" = 'My Business' AND btrim(t."name") <> '';

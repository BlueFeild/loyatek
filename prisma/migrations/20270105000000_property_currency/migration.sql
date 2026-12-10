-- عملة خدمة العقارات (null = عملة الشركة)
ALTER TABLE "property_settings" ADD COLUMN IF NOT EXISTS "currency" TEXT;

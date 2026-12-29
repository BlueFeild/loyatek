-- مسودة الحملة: كل خانات شاشة الحملات (الجمهور، النص، الصور، الأزرار، الميعاد) عشان التاجر يحفظ ويكمّل بعدين
ALTER TABLE "whatsapp_campaigns" ADD COLUMN IF NOT EXISTS "draft" JSONB;

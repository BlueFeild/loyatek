-- فيديو وجولة افتراضية لكل عقار (لينكات بس)
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "videoUrl" TEXT;
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "tourUrl" TEXT;

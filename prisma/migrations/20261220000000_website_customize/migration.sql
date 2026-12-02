-- الموقع التعريفي: صورة المشاركة + أيقونة التاب + Google Analytics + Meta Pixel
ALTER TABLE "website_settings" ADD COLUMN IF NOT EXISTS "ogImageDataUrl" TEXT;
ALTER TABLE "website_settings" ADD COLUMN IF NOT EXISTS "faviconDataUrl" TEXT;
ALTER TABLE "website_settings" ADD COLUMN IF NOT EXISTS "gaId" TEXT;
ALTER TABLE "website_settings" ADD COLUMN IF NOT EXISTS "metaPixelId" TEXT;

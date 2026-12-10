-- عملة كل عقار + المبلغ زي ما التاجر كتبه (null = السلوك القديم: price بالدولار)
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "priceCurrency" TEXT;
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "priceAmount" DECIMAL(18,6);

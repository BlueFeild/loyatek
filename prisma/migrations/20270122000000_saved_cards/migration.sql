-- البطاقات المحفوظة لدفع اشتراك المنصة: رمز SkipCash المتشفّر + آخر 4 أرقام للعرض بس (رقم البطاقة عمره ما بيوصل لنا)
CREATE TABLE IF NOT EXISTS "saved_cards" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "brand" TEXT,
  "last4" TEXT,
  "expiry" TEXT,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "saved_cards_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "saved_cards_tenantId_tokenHash_key" ON "saved_cards"("tenantId", "tokenHash");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'saved_cards_tenantId_fkey') THEN
    ALTER TABLE "saved_cards" ADD CONSTRAINT "saved_cards_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

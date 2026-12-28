-- "أضف بطاقة" من غير شراء: مبلغ تأكيد صغير في صفحة SkipCash بيتحفظ منه رمز البطاقة وبيرجع تلقائي (مش إيراد، فمش في subscription_orders)
CREATE TABLE IF NOT EXISTS "card_checks" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "amount" DECIMAL(18,6) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "cardSaved" BOOLEAN NOT NULL DEFAULT false,
  "skipcashPaymentId" TEXT,
  "refundId" TEXT,
  "refundTries" INTEGER NOT NULL DEFAULT 0,
  "refundError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "card_checks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "card_checks_skipcashPaymentId_key" ON "card_checks"("skipcashPaymentId");
CREATE INDEX IF NOT EXISTS "card_checks_tenantId_createdAt_idx" ON "card_checks"("tenantId", "createdAt");
CREATE INDEX IF NOT EXISTS "card_checks_status_createdAt_idx" ON "card_checks"("status", "createdAt");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'card_checks_tenantId_fkey') THEN
    ALTER TABLE "card_checks" ADD CONSTRAINT "card_checks_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

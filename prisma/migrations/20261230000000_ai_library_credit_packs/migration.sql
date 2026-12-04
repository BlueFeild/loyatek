-- مكتبة استوديو الذكاء الاصطناعي (المفضلة) + باقات نقاط إضافية (2026-12-04) - idempotent
ALTER TABLE "ai_generations" ADD COLUMN IF NOT EXISTS "favorite" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "ai_generations_tenantId_favorite_idx" ON "ai_generations"("tenantId", "favorite");

ALTER TABLE "platform_settings" ADD COLUMN IF NOT EXISTS "aiCreditPacks" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "subscription_orders" ADD COLUMN IF NOT EXISTS "aiCreditPackId" TEXT;
ALTER TABLE "subscription_orders" ADD COLUMN IF NOT EXISTS "aiCreditPackCredits" INTEGER;

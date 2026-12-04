-- "نشاطك التجاري" لاستوديو الذكاء الاصطناعي (صف واحد لكل شركة) - idempotent
CREATE TABLE IF NOT EXISTS "ai_brand_profiles" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "about" TEXT NOT NULL DEFAULT '',
  "tone" TEXT NOT NULL DEFAULT 'friendly',
  "dialect" TEXT NOT NULL DEFAULT 'qatari',
  "logoDataUrl" TEXT,
  "colors" JSONB NOT NULL DEFAULT '[]',
  "links" JSONB NOT NULL DEFAULT '{}',
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_brand_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_brand_profiles_tenantId_key" ON "ai_brand_profiles"("tenantId");

-- دومينات الموقع التعريفي (2026-12-02): اسم مجاني على blue-field.co + دومين العميل
CREATE TABLE IF NOT EXISTS "website_domains" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "subdomain" TEXT,
  "customDomain" TEXT,
  "customStatus" TEXT NOT NULL DEFAULT 'PENDING',
  "customCheckedAt" TIMESTAMP(3),
  "customVerifiedAt" TIMESTAMP(3),
  "customError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "website_domains_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "website_domains_tenantId_key" ON "website_domains"("tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "website_domains_subdomain_key" ON "website_domains"("subdomain");
CREATE UNIQUE INDEX IF NOT EXISTS "website_domains_customDomain_key" ON "website_domains"("customDomain");

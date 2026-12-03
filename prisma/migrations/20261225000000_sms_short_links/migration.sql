-- روابط مختصرة لحملات الـ SMS + ضغطات مميزة لكل مستلم (idempotent)
CREATE TABLE IF NOT EXISTS "sms_short_links" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "clicks" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sms_short_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "sms_short_links_code_key" ON "sms_short_links"("code");
CREATE INDEX IF NOT EXISTS "sms_short_links_tenantId_campaignId_idx" ON "sms_short_links"("tenantId", "campaignId");

CREATE TABLE IF NOT EXISTS "sms_link_clicks" (
  "id" TEXT NOT NULL,
  "linkId" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "rk" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sms_link_clicks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "sms_link_clicks_linkId_rk_key" ON "sms_link_clicks"("linkId", "rk");

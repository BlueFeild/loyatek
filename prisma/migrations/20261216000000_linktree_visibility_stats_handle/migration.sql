-- Link-in-Bio: إخفاء لينك / يظهر لحد تاريخ، اسم صفحة قصير، وزيارات ونقرات باليوم (2026-12-01)
ALTER TABLE "linktree_links" ADD COLUMN IF NOT EXISTS "hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "linktree_links" ADD COLUMN IF NOT EXISTS "showUntil" TIMESTAMP(3);
ALTER TABLE "linktree_settings" ADD COLUMN IF NOT EXISTS "handle" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "linktree_settings_handle_key" ON "linktree_settings"("handle");

CREATE TABLE IF NOT EXISTS "linktree_daily_stats" (
    "tenantId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "linktree_daily_stats_pkey" PRIMARY KEY ("tenantId", "day")
);

CREATE TABLE IF NOT EXISTS "linktree_link_daily_clicks" (
    "tenantId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "linktree_link_daily_clicks_pkey" PRIMARY KEY ("linkId", "day")
);
CREATE INDEX IF NOT EXISTS "linktree_link_daily_clicks_tenantId_day_idx" ON "linktree_link_daily_clicks"("tenantId", "day");

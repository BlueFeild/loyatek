-- خطط أسبوعي من الأفكار + أرقام البوستات بعد ما نزلت (Helper B, 2026-12-05)
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "planWeek" TEXT;
CREATE INDEX IF NOT EXISTS "social_posts_tenantId_planWeek_idx" ON "social_posts"("tenantId", "planWeek");

CREATE TABLE IF NOT EXISTS "social_post_insights" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "reach" INTEGER,
    "impressions" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "videoViews" INTEGER,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "reason" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "social_post_insights_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "social_post_insights_targetId_key" ON "social_post_insights"("targetId");
CREATE INDEX IF NOT EXISTS "social_post_insights_tenantId_fetchedAt_idx" ON "social_post_insights"("tenantId", "fetchedAt");

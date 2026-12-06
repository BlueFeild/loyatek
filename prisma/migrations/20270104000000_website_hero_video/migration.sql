-- فيديو غلاف الموقع التعريفي: فيديو واحد لكل شركة (BYTEA)
CREATE TABLE IF NOT EXISTS "website_hero_videos" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "website_hero_videos_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "website_hero_videos_tenantId_key" ON "website_hero_videos"("tenantId");
-- الفيديو كبير: نخليه برّه الصف (مايتضغطش) عشان قراءة جزء منه تبقى سريعة
ALTER TABLE "website_hero_videos" ALTER COLUMN "data" SET STORAGE EXTERNAL;

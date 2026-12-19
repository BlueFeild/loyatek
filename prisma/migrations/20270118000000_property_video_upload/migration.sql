-- فيديو مرفوع لكل عقار: فيديو واحد لكل عقار (BYTEA)
CREATE TABLE IF NOT EXISTS "property_videos" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "property_videos_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "property_videos_listingId_key" ON "property_videos"("listingId");
CREATE INDEX IF NOT EXISTS "property_videos_tenantId_idx" ON "property_videos"("tenantId");
-- الفيديو كبير: نخليه برّه الصف (مايتضغطش) عشان قراءة جزء منه تبقى سريعة
ALTER TABLE "property_videos" ALTER COLUMN "data" SET STORAGE EXTERNAL;

-- صندوق السوشيال: إسناد المحادثة لموظف + حالتها (مفتوحة / خلصت) + الردود الجاهزة + إشعار الرسالة الجديدة (2027-01-02)
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SOCIAL_MESSAGE';

CREATE TABLE IF NOT EXISTS "social_threads" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "threadKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "assignedToUserId" TEXT,
  "doneAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "social_threads_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "social_threads_accountId_kind_threadKey_key" ON "social_threads"("accountId", "kind", "threadKey");
CREATE INDEX IF NOT EXISTS "social_threads_tenantId_assignedToUserId_idx" ON "social_threads"("tenantId", "assignedToUserId");

CREATE TABLE IF NOT EXISTS "social_saved_replies" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "shortcut" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "social_saved_replies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "social_saved_replies_tenantId_shortcut_key" ON "social_saved_replies"("tenantId", "shortcut");

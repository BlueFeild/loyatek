-- واتساب: المحادثات اللي ماتقريتش + إشعار رسالة جديدة (2026-12-01)
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'WHATSAPP_MESSAGE';
ALTER TABLE "whatsapp_conversations" ADD COLUMN IF NOT EXISTS "lastReadAt" TIMESTAMP(3);
-- المحادثات القديمة كلها تتعلّم مقرية (عشان محدش يلاقي مئات "جديد" أول يوم)
UPDATE "whatsapp_conversations" SET "lastReadAt" = NOW() WHERE "lastReadAt" IS NULL;

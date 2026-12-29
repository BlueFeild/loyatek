-- صور وصوت وفيديو وملفات العملاء في محادثات واتساب
CREATE TABLE IF NOT EXISTS "whatsapp_chat_files" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "waMediaId" TEXT NOT NULL,
  "phoneNumberId" TEXT,
  "kind" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "name" TEXT,
  "size" INTEGER NOT NULL DEFAULT 0,
  "data" BYTEA,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "triedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_chat_files_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_chat_files_messageId_key" ON "whatsapp_chat_files"("messageId");
CREATE INDEX IF NOT EXISTS "whatsapp_chat_files_tenantId_createdAt_idx" ON "whatsapp_chat_files"("tenantId", "createdAt");
ALTER TABLE "whatsapp_chat_files" ALTER COLUMN "data" SET STORAGE EXTERNAL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_chat_files_messageId_fkey') THEN
    ALTER TABLE "whatsapp_chat_files" ADD CONSTRAINT "whatsapp_chat_files_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "whatsapp_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

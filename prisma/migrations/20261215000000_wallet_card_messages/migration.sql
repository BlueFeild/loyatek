-- كارت الولاء: رسايل الواتساب التلقائية + شروط أبسط (2026-12-01)
ALTER TABLE "wallet_settings" ADD COLUMN IF NOT EXISTS "waNotify" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "wallet_settings" ADD COLUMN IF NOT EXISTS "waTemplateLang" TEXT NOT NULL DEFAULT 'en';
ALTER TABLE "wallet_settings" ALTER COLUMN "termsText" SET DEFAULT 'By joining, you agree to get messages about your card and rewards on WhatsApp. You can stop them any time by replying STOP.';
-- الشروط القديمة الافتراضية (فيها SMS و BlueField) بتتغير بس لو التاجر ماعدّلهاش
UPDATE "wallet_settings" SET "termsText" = 'By joining, you agree to get messages about your card and rewards on WhatsApp. You can stop them any time by replying STOP.'
WHERE "termsText" = 'By joining this loyalty program, you agree to receive points, offers, and updates via WhatsApp and SMS. Points expire per the schedule shown on your pass. BlueField and the merchant may update these terms at any time.';

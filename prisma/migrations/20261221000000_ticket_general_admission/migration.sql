-- دخول عام (تذاكر من غير كراسي) - 2026-12-03
-- العروض القديمة كلها SEATED زي ما هي
ALTER TABLE "seat_events" ADD COLUMN IF NOT EXISTS "seating" TEXT NOT NULL DEFAULT 'SEATED';
ALTER TABLE "seat_events" ADD COLUMN IF NOT EXISTS "ticketTypes" JSONB NOT NULL DEFAULT '[]';

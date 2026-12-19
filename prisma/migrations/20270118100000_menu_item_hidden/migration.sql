-- صنف مخفي عن الزباين (بيفضل في لوحة التاجر)
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "hidden" BOOLEAN NOT NULL DEFAULT false;

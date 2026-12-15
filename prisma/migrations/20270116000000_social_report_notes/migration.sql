-- ملخص الفريق على التقرير الشهري (idempotent)
CREATE TABLE IF NOT EXISTS "social_report_notes" (
  "tenantId" TEXT NOT NULL,
  "month" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "social_report_notes_pkey" PRIMARY KEY ("tenantId", "month")
);

-- عملة لكل طريقة دفع + صور التحويل (فورًا / InstaPay / تحويل بنكي)
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "payAmount" DECIMAL(18,3);
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "payCurrency" TEXT;
ALTER TABLE "catalog_orders" ADD COLUMN IF NOT EXISTS "payAmount" DECIMAL(18,3);
ALTER TABLE "catalog_orders" ADD COLUMN IF NOT EXISTS "payCurrency" TEXT;
ALTER TABLE "seat_orders" ADD COLUMN IF NOT EXISTS "payAmount" DECIMAL(18,3);
ALTER TABLE "seat_orders" ADD COLUMN IF NOT EXISTS "payCurrency" TEXT;

CREATE TABLE IF NOT EXISTS "payment_proofs" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "refId" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "data" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_proofs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "payment_proofs_kind_refId_key" ON "payment_proofs"("kind", "refId");
CREATE INDEX IF NOT EXISTS "payment_proofs_tenantId_kind_idx" ON "payment_proofs"("tenantId", "kind");

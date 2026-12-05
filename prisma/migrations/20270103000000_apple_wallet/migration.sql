-- Apple Wallet: تسجيلات الموبايلات + آخر تحديث لكل كارت (جداول جديدة بس، idempotent)
CREATE TABLE IF NOT EXISTS "apple_wallet_registrations" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "deviceLibraryIdentifier" TEXT NOT NULL,
    "passTypeIdentifier" TEXT NOT NULL,
    "serialNumber" TEXT NOT NULL,
    "pushToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "apple_wallet_registrations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "apple_wallet_registrations_deviceLibraryIdentifier_passType_key"
    ON "apple_wallet_registrations"("deviceLibraryIdentifier", "passTypeIdentifier", "serialNumber");
CREATE INDEX IF NOT EXISTS "apple_wallet_registrations_serialNumber_idx" ON "apple_wallet_registrations"("serialNumber");
CREATE INDEX IF NOT EXISTS "apple_wallet_registrations_tenantId_idx" ON "apple_wallet_registrations"("tenantId");

CREATE TABLE IF NOT EXISTS "apple_wallet_passes" (
    "serialNumber" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "apple_wallet_passes_pkey" PRIMARY KEY ("serialNumber")
);
CREATE INDEX IF NOT EXISTS "apple_wallet_passes_tenantId_idx" ON "apple_wallet_passes"("tenantId");

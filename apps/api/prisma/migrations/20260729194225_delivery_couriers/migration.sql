ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'COURIER';

ALTER TABLE "User" ADD COLUMN "courierTenantId" TEXT;
CREATE INDEX "User_courierTenantId_idx" ON "User"("courierTenantId");

CREATE TABLE "Courier" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "userId" TEXT,
  "pairId" TEXT,
  "pairHash" TEXT,
  "pairExpiresAt" TIMESTAMP(3),
  "pairAttempts" INTEGER NOT NULL DEFAULT 0,
  "pairedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Courier_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Courier_userId_key" ON "Courier"("userId");
CREATE UNIQUE INDEX "Courier_pairId_key" ON "Courier"("pairId");
CREATE INDEX "Courier_tenantId_idx" ON "Courier"("tenantId");

ALTER TABLE "Courier" ADD CONSTRAINT "Courier_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Courier" ADD CONSTRAINT "Courier_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Order" ADD COLUMN "courierId" TEXT;
CREATE INDEX "Order_courierId_idx" ON "Order"("courierId");
ALTER TABLE "Order" ADD CONSTRAINT "Order_courierId_fkey" FOREIGN KEY ("courierId") REFERENCES "Courier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- PRD 35: Polar payments. Plan.polarProductId links a paid plan to its Polar
-- product; PolarSubscription is the per-tenant subscription bookkeeping
-- (Tenant.planId stays the entitlement source of truth).
ALTER TABLE "Plan" ADD COLUMN "polarProductId" TEXT;
CREATE UNIQUE INDEX "Plan_polarProductId_key" ON "Plan"("polarProductId");

-- CreateTable
CREATE TABLE "PolarSubscription" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "polarSubscriptionId" TEXT NOT NULL,
    "polarCustomerId" TEXT NOT NULL,
    "polarProductId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "currentPeriodEnd" TIMESTAMP(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PolarSubscription_tenantId_key" ON "PolarSubscription"("tenantId");
CREATE UNIQUE INDEX "PolarSubscription_polarSubscriptionId_key" ON "PolarSubscription"("polarSubscriptionId");
CREATE INDEX "PolarSubscription_polarProductId_idx" ON "PolarSubscription"("polarProductId");

-- AddForeignKey
ALTER TABLE "PolarSubscription" ADD CONSTRAINT "PolarSubscription_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

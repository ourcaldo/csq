-- Add optional channel scope to Scenario. NULL keeps existing scenarios
-- active for every channel in the tenant.
ALTER TABLE "Scenario" ADD COLUMN "channelId" TEXT;

ALTER TABLE "Scenario"
  ADD CONSTRAINT "Scenario_channelId_fkey"
  FOREIGN KEY ("channelId") REFERENCES "Channel"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Scenario_tenantId_channelId_status_idx"
  ON "Scenario"("tenantId", "channelId", "status");

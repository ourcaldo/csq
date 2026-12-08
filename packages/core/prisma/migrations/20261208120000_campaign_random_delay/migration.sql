-- Owner request 2026-12-08: campaign random delay. delaySeconds stays the
-- fixed gap (or the MIN of the random range); delayMaxSeconds non-null turns
-- the gap into a fresh random draw per send.
ALTER TABLE "Campaign" ADD COLUMN "delayMaxSeconds" INTEGER;

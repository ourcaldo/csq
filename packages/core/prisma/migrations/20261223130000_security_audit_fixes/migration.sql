-- Security audit fixes (2026-12-23).
-- Admin session revocation stamp, knowledge quota accounting, public media
-- flag, and campaign send lease timestamp.

ALTER TABLE "AdminUser" ADD COLUMN "passwordChangedAt" TIMESTAMP(3);

ALTER TABLE "Knowledge" ADD COLUMN "sourceByteSize" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "MediaAsset" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "CampaignMessage" ADD COLUMN "claimedAt" TIMESTAMP(3);

CREATE INDEX "CampaignMessage_status_claimedAt_idx" ON "CampaignMessage"("status", "claimedAt");

-- Preserve public delivery for existing campaign images and outbound message
-- media while keeping inbound media, avatars, and logos private.
UPDATE "MediaAsset" m
SET "isPublic" = true
WHERE EXISTS (
  SELECT 1 FROM "Message" msg
  WHERE msg."mediaId" = m."id" AND msg."direction" = 'OUTBOUND'
)
OR EXISTS (
  SELECT 1 FROM "Campaign" c
  WHERE m."id" = ANY(c."imageIds")
);

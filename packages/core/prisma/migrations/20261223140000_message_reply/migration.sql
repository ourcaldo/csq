-- Reply to a specific message/bubble (2026-12-23).
-- Message.replyToId links a reply to the quoted row; OutboundMessage carries
-- the provider quote snapshot until the worker drains it.

ALTER TABLE "Message" ADD COLUMN "replyToId" TEXT;

ALTER TABLE "OutboundMessage" ADD COLUMN "replyToWaMessageId" TEXT;
ALTER TABLE "OutboundMessage" ADD COLUMN "replyToFromMe" BOOLEAN;
ALTER TABLE "OutboundMessage" ADD COLUMN "replyToBody" TEXT;

CREATE INDEX "Message_tenantId_replyToId_idx" ON "Message"("tenantId", "replyToId");

ALTER TABLE "Message"
ADD CONSTRAINT "Message_replyToId_fkey"
FOREIGN KEY ("replyToId") REFERENCES "Message"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

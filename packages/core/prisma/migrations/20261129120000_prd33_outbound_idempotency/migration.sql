-- M5 (audit 2026-11-29, PRD 33 amendment): outbound send idempotency.
-- A caller retry after a 502 timeout must return the first attempt's outcome,
-- never send the customer the same message twice. Partial unique index:
-- (tenantId, idempotencyKey) where not null. Prisma cannot express a partial
-- unique index in schema.prisma; the index is documented there as a comment.
-- Mirrors the Message (tenantId, waMessageId) partial index.
ALTER TABLE "OutboundMessage" ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "OutboundMessage_tenantId_idempotencyKey_key"
ON "OutboundMessage" ("tenantId", "idempotencyKey")
WHERE "idempotencyKey" IS NOT NULL;

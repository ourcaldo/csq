-- Owner request 2026-12-13: the public pricing page highlights one plan as
-- "Most Popular". Admin-managed flag on the Plan catalog.
ALTER TABLE "Plan" ADD COLUMN "featured" BOOLEAN NOT NULL DEFAULT false;

-- Owner request 2026-12-20: remove the Excel/CSV and Google Sheets data source
-- feature (Sumber Data). Pengetahuan (Knowledge) stays the single knowledge
-- store. Drops the source tables and shrinks InventorySource to MANUAL.

-- Clean legacy attribution before shrinking the enum.
DELETE FROM "InventorySnapshot" WHERE "source" <> 'MANUAL';
UPDATE "Inventory" SET "source" = 'MANUAL', "sourceRef" = NULL WHERE "source" <> 'MANUAL';

ALTER TYPE "InventorySource" RENAME TO "InventorySource_old";
CREATE TYPE "InventorySource" AS ENUM ('MANUAL');
ALTER TABLE "Inventory" ALTER COLUMN "source" DROP DEFAULT;
ALTER TABLE "Inventory" ALTER COLUMN "source" TYPE "InventorySource" USING ("source"::text::"InventorySource");
ALTER TABLE "Inventory" ALTER COLUMN "source" SET DEFAULT 'MANUAL';
ALTER TABLE "InventorySnapshot" ALTER COLUMN "source" TYPE "InventorySource" USING ("source"::text::"InventorySource");
DROP TYPE "InventorySource_old";

DROP TABLE "SyncLog";
DROP TABLE "SourceRow";
DROP TABLE "DataSource";
DROP TABLE "TenantCredential";
DROP TYPE "SyncLogStatus";
DROP TYPE "DataSourceStatus";
DROP TYPE "DataSourceType";

-- Legacy setting key from the removed priority matrix.
UPDATE "Tenant" SET "settings" = "settings" - 'sourcePriority' WHERE "settings" ? 'sourcePriority';

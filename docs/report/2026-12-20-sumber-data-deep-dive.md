# Sumber Data Deep Dive: Excel/CSV and Google Sheets (2026-12-20)

Owner request 2026-12-20: deep dive into the Sumber Data subsystem, which
today uses Excel/CSV uploads and Google Sheets. Three parallel explorations
(pipeline, surface, gaps/risks), with the top findings re-verified in source
by the main agent. Static audit on branch `monorepo`; no live Google/DB
calls made.

## What exists today

- **Two live source types**: `EXCEL` (also covers CSV, parsed with exceljs)
  and `GOOGLE_SHEETS` (OAuth via googleapis). `MANUAL` exists in the enum
  and the priority matrix, but no DataSource row of type MANUAL is ever
  created; manual stock flows through `inventory.update`.
- **Two payloads per source**:
  1. `SourceRow`: every parsed row as JSON, replaced on each sync, read by
     the agent through `source.search` (ILIKE over JSON text, ACTIVE
     sources only).
  2. When `dataType = "produk"`: `applyImport` upserts `Product` rows and
     writes per-source `InventorySnapshot` rows; `resolveInventoryBySnapshots`
     picks the canonical stock using `Tenant.settings.sourcePriority`
     (default MANUAL > EXCEL > GOOGLE_SHEETS). This is the only place
     source priority is applied.
- **Knowledge is separate**: FAQ/POLICY/BUSINESS_INFO entries and
  PDF/DOCX uploads go to `Knowledge` + `KnowledgeEmbedding` (pgvector,
  1024 dims, HNSW cosine) and are read by `knowledge.search` (semantic with
  keyword fallback). Excel/Sheets imports never produce embeddings.
- **Who runs what**: the worker owns the 5-minute `sheets-sync` tick
  (`services/scheduler.ts`, lock `sheets-sync` 240s). The dashboard runs
  Excel parsing, OAuth, connect/confirm and manual "Sync Sekarang"
  in-process. `apps/api` has no ingestion routes; agents only reach data
  through tools (`source.search`, `knowledge.search`, `product.*`,
  `inventory.read`).
- **Plan gating**: data sources are not gated by any plan feature; the only
  plan lever near them is `mediaBytesLimit`, which they bypass (see M6).

## Verified high-severity findings

### H1. Large imports roll back silently (Prisma 5s interactive transaction)
`packages/core/src/lib/import-apply.ts:65-144` runs 4-5 queries per product
(findFirst, updateMany/create, snapshot upsert, snapshots findMany,
inventory upsert) inside one `withTenantTransaction` call. That helper uses
`basePrisma.$transaction(async tx => ...)` with no timeout override
(`packages/core/src/lib/tenant-context.ts`), so Prisma's default 5000 ms
applies. On remote Neon latency a few hundred rows exhaust the budget; the
catch zeroes `created/updated` and pushes an error string into
`summary.errors`. `apps/dashboard/src/pages/api/import/excel/confirm.ts:70-85`
only reads `created + updated` and logs errors to the server console - the
owner sees `imported: 0` with no message. The advertised 10k row cap is
unreachable in practice.

### H2. Sheets sync reports ACTIVE after a rolled-back import
`services/scheduler.ts` `syncOne` calls `applyImport`, ignores
`summary.errors`, then unconditionally writes `lastSyncAt` and
`status: "ACTIVE"`. A permanently failing mapping (or a timeout rollback)
looks healthy forever and retries every 5 minutes. This is the exact
"sheet says in stock, agent sells phantom stock" failure.

### H3. Deleting a source leaves orphaned InventorySnapshot rows
`apps/dashboard/src/pages/api/dashboard/sources/[id].ts` hard-deletes the
DataSource; `SourceRow` cascades via FK, but `InventorySnapshot` has no FK
to DataSource (it keys on the `InventorySource` enum). The deleted sheet's
snapshot keeps winning `resolveInventoryBySnapshots` forever, with no UI to
see or remove it.

### H4. Excel upload size is effectively ~750 KB, not 10 MB
`apps/dashboard/src/pages/api/import/excel.ts` and `confirm.ts` export no
`config.api.bodyParser.sizeLimit`, so Next.js applies the default 1 MB body
limit. The base64 payload of a 10 MB file is ~13 MB; the in-handler 10 MB
check is unreachable and the real cap is ~750 KB binary, returning a raw
413. `confirm.ts` has no byte cap at all and `excelUploadSchema.base64` is
an unbounded string. `knowledge/upload.ts` correctly sets 15 MB.

### H5. Suspended tenants keep syncing
`syncAllSheetsSources` selects ACTIVE/ERROR sources without `tenantActive()`
(unlike campaigns, scenarios and the agent loop). Suspended tenants' data
keeps being rewritten every 5 minutes and Google API quota is consumed.

## Medium findings

- **M1. No chunking for knowledge documents.** A PDF/DOCX becomes one
  `Knowledge` row and one `embed()` call on the full text. Documents beyond
  the provider's input window fail to embed (fail-soft, console.warn only)
  and silently degrade to keyword-only search - exactly the "ask the policy
  PDF" case the product sells. No length cap on `content`.
- **M2. Embedding cost and hygiene.** Every FAQ edit re-embeds every row in
  the group (no content hash, `embedBatch` is dead code); no per-tenant cap
  on knowledge rows or embedding calls (unmetered beyond `LlmUsage`
  telemetry); `LLM_EMBEDDING_DIM` mismatch with `vector(1024)` fails
  silently; missing key means semantic search is off with no signal to the
  owner.
- **M3. Sheets sync has no diffing, backoff, history, or timeout.**
  Every 5 minutes each source re-reads the whole sheet and deletes +
  re-inserts every `SourceRow` even when unchanged (write amplification);
  transient 429/5xx flips the source to ERROR and retries hard every tick
  forever; refreshed OAuth tokens are not persisted; `SyncLog` exists in
  schema but has zero writers (PRD FEA-7 sync history missing); `readSheet`
  has no timeout and the 240s lock can expire under a hung call.
- **M4. `source.search` is a sequential scan with no relevance.** ILIKE
  `%query%` over `data::text` with no trigram index, no escaping of `%`/`_`,
  ordered by source/rowIndex, no freshness in the result. Every agent
  product question pays a full scan of the tenant's rows.
- **M5. Source authority is half-implemented.** `sourcePriority` arbitrates
  inventory quantity only. `source.search` returns no priority, confidence
  or `lastSyncAt`, knowledge retrieval ignores sources, and conflicts are
  never detected or escalated (AGENTS rule "prefer authoritative, escalate
  on conflict" is implemented for exactly one field).
- **M6. Quota accounting holes.** `knowledge/upload.ts` calls
  `checkMediaQuota` but never creates a `MediaAsset`, so knowledge uploads
  consume no quota; Excel/Sheets rows are unmetered; only WhatsApp/campaign
  media count toward `mediaBytesLimit`.
- **M7. Imports are upsert-only.** A product removed from the sheet stays
  in `Product` forever; stale SKUs accumulate. `replaceSourceRows` runs in a
  separate transaction after `applyImport`, so a failed product import can
  leave fresh rows next to rolled-back products.

## Low findings (selected)

- `ImportTooLargeError` propagates as an unhandled 500 (friendly message
  never reaches the owner).
- Excel uploads create a new DataSource each time, all ACTIVE forever, no
  dedup or cap.
- Settings copy says sheets sync every 15 minutes; the cron is every 5.
- `provision-tenant.ts` seeds a legacy `"MEMORY"` entry into
  `sourcePriority` (filtered on read, never cleaned).
- HNSW `ef_search` is never tuned; documented ceiling at scale.
- No ingestion/retrieval self-checks exist at all (the only subsystem
  without one).
- RLS docs contradict each other (owner vs csq_app); every raw-SQL path
  sets context manually, so code isolation is correct regardless.

## What is fine / deliberate

- 10k row and 10 MB caps as OOM guards; in-memory parsing by design for the
  4 GB VPS target.
- Embeddings fail-soft (a knowledge write never fails on the provider);
  keyword fallback is intentional.
- No embeddings on spreadsheet rows (structured data stays in SourceRow +
  Product tables).
- `replaceSourceRows` is atomic and batched at 500.
- Product import snapshots + priority resolution + rollback on row error
  are solid; tenant gating and raw-SQL context setting are correct.

## Recommended fix order

1. **H1 + H2 + M7**: batch the import (pre-fetch products, chunked
   transactions or upsert loops with per-chunk commits and a higher
   timeout), surface `summary.errors` in the API response and UI, and make
   `syncOne` set ERROR when `summary.errors` is non-empty.
2. **H4**: set `bodyParser.sizeLimit` on the Excel routes (match the 10 MB
   binary cap + base64 overhead) and cap `confirm` the same way.
3. **H3**: delete `InventorySnapshot` rows for the deleted source (by
   source enum + tenant) and recompute canonical inventory for affected
   products, or add a `sourceId` column with cascade.
4. **H5**: skip suspended tenants in `syncAllSheetsSources`.
5. **M1 + M2**: chunk knowledge text (e.g. 800-1000 tokens with overlap),
   one embedding per chunk, cap stored/embedded text, content-hash skip for
   unchanged rows, surface "semantic search off" when embeddings are not
   configured.
6. **M3**: write `SyncLog` rows, hash-skip unchanged sheets, backoff on
   ERROR, timeout `readSheet`, persist refreshed tokens.
7. **M4 + M5**: trigram index for `source.search`, escape LIKE
   wildcards, include `lastSyncAt`/source/priority in results, and apply
   source priority to knowledge/source retrieval or explicitly document
   that priority is inventory-only.
8. **M6**: decide deliberately: count knowledge/import bytes toward the
   quota (requires a size column on Knowledge or a MediaAsset link) or
   document them as exempt.
9. **L items**: friendly 413/too-large errors, dedupe Excel DataSources,
   fix the 15-minute copy, clean legacy MEMORY, add an ingestion
   self-check script.

## Open questions for the owner

1. Should data imports count against `mediaBytesLimit` (M6), or stay a
   separate, unmetered allowance?
2. Should removing a product from the sheet remove it from `Product`
   (M7), or keep it with a "stale" flag? Upsert-only is safer for order
   history but accumulates dead SKUs.
3. Is `sourcePriority` meant to apply beyond stock (M5) - e.g. products
   and knowledge - or is inventory-only the intended contract?

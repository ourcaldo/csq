-- Rebrand 2026-12-21: internal quick-message template kind renamed from CSQ
-- to ATTCos. Existing Tenant.settings.messageTemplates entries are updated in
-- place so no quick message disappears after deploy.

UPDATE "Tenant"
SET "settings" = jsonb_set(
  "settings",
  '{messageTemplates}',
  (
    SELECT COALESCE(
      jsonb_agg(
        CASE
          WHEN elem->>'kind' = 'CSQ' THEN jsonb_set(elem, '{kind}', '"ATTCos"')
          ELSE elem
        END
      ),
      '[]'::jsonb
    )
    FROM jsonb_array_elements("settings"->'messageTemplates') AS elem
  )
)
WHERE "settings" ? 'messageTemplates'
  AND jsonb_typeof("settings"->'messageTemplates') = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("settings"->'messageTemplates') AS elem
    WHERE elem->>'kind' = 'CSQ'
  );

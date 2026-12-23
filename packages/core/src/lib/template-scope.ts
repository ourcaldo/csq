import { cloudApiConfigSchema } from "@attcos/core/types/whatsapp";

// Client-safe template/channel matching helpers. Kept separate from
// message-templates.ts so dashboard components never pull Prisma/server code
// into the browser bundle.

export type TemplateScopeKind = "ATTCos" | "META";

// WABA ID from the channel column with the legacy config fallback.
export function channelWabaId(channel: {
  wabaId: string | null;
  config: unknown;
}): string | null {
  const cfg = cloudApiConfigSchema.safeParse(channel.config);
  return channel.wabaId ?? (cfg.success ? cfg.data.businessAccountId ?? null : null);
}

// A Meta template belongs to exactly one WABA. Sending it through a Cloud API
// channel from another WABA fails with Meta 132001 (template not found).
export function metaTemplateMatchesWaba(
  template: { kind: TemplateScopeKind; metaWabaId?: string },
  wabaId: string | null
): boolean {
  if (template.kind !== "META") return true;
  return !!wabaId && template.metaWabaId === wabaId;
}

// Find the synced Meta template with this name/language owned by the target
// WABA. Duplicate names across WABAs are allowed by Meta, so the WABA is part
// of the lookup key.
export function findMetaTemplateForWaba<
  T extends { kind: TemplateScopeKind; metaName?: string; metaLanguage?: string; metaWabaId?: string },
>(templates: T[], name: string, language: string, wabaId: string | null): T | undefined {
  return templates.find(
    (t) =>
      t.kind === "META" &&
      t.metaName === name &&
      (t.metaLanguage ?? "id") === language &&
      metaTemplateMatchesWaba(t, wabaId)
  );
}

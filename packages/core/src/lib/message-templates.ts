import { z } from "zod";
import crypto from "crypto";
import prisma from "@attcos/core/lib/db";
import type { Prisma } from "@prisma/client";
import {
  cloudApiConfigSchema,
  type CloudApiConfig,
  type MetaMessageTemplate,
} from "@attcos/core/types/whatsapp";
import {
  createCloudApiTemplate,
  deleteCloudApiTemplate,
  listCloudApiTemplates,
  updateCloudApiTemplate,
} from "@attcos/core/services/whatsapp";

// Per-tenant message templates, stored in Tenant.settings.messageTemplates
// (Json column) - same pattern as emailProvider/googleSheets.
//
// Two kinds:
// - ATTCos: internal quick-message templates. Free-form text shortcuts the
//   system or staff sends INSIDE the 24h WhatsApp customer-service window
//   (session-close greeting, agent fallback, slash commands, etc.). No Meta
//   approval needed.
// - META: templates synced from the tenant's WhatsApp Business Account via
//   Graph API. Read-only in the dashboard; Meta is the source of truth for
//   name, language, status, category and components.

export const templateKindSchema = z.enum(["ATTCos", "META"]);
export type TemplateKind = z.infer<typeof templateKindSchema>;

export const messageTemplateSchema = z.object({
  id: z.string().uuid(),
  // Stable key the system reads (session_end, agent_fallback, window_greeting).
  // Custom keys are allowed for scenario/shortcut use.
  key: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9_]+$/, "huruf kecil, angka, underscore"),
  label: z.string().min(1).max(80),
  kind: templateKindSchema,
  // ATTCos: the literal message body. META: extracted BODY preview (optional).
  body: z.string().max(65536),
  // META: template identity and synced metadata from Meta.
  metaName: z.string().min(1).max(512).optional(),
  metaLanguage: z.string().min(2).max(16).optional(),
  metaTemplateId: z.string().max(64).optional(),
  metaStatus: z.string().max(32).optional(),
  metaCategory: z.string().max(32).optional(),
  // Raw components JSON string (kept for future variable/button sends).
  metaComponents: z.string().max(262144).optional(),
  metaRejectedReason: z.string().max(500).optional(),
  metaQualityScore: z.string().max(32).optional(),
  metaWabaId: z.string().max(64).optional(),
  metaSyncedAt: z.string().optional(),
});
export type MessageTemplate = z.infer<typeof messageTemplateSchema>;

export const templatesListSchema = z.array(messageTemplateSchema);

// Tenant.settings wrapper - only the keys we own are written; others merged.
const storedSettingsSchema = z.record(z.unknown());

function parseTemplates(raw: unknown): MessageTemplate[] {
  if (!raw) return [];
  const parsed = z.array(z.unknown()).safeParse(raw);
  if (!parsed.success) return [];
  const out: MessageTemplate[] = [];
  for (const item of parsed.data) {
    const t = messageTemplateSchema.safeParse(item);
    if (t.success) out.push(t.data);
  }
  return out;
}

export async function listTemplates(tenantId: string): Promise<MessageTemplate[]> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });
  if (!tenant) return [];
  const raw = z.record(z.unknown()).safeParse(tenant.settings ?? {});
  if (!raw.success) return [];
  return parseTemplates(raw.data.messageTemplates);
}

export async function saveTemplates(
  tenantId: string,
  templates: MessageTemplate[]
): Promise<void> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });
  if (!tenant) throw new Error("Tenant tidak ditemukan");
  const existing = storedSettingsSchema.safeParse(tenant.settings ?? {});
  const settings: Prisma.InputJsonValue = {
    ...(existing.success ? existing.data : {}),
    messageTemplates: templates,
  };
  await prisma.tenant.update({
    where: { id: tenantId },
    data: { settings },
  });
}

// Resolve a template body by key, falling back to the provided default.
// Returns undefined for META templates without a metaName (caller decides).
export async function getTemplateBody(
  tenantId: string,
  key: string,
  fallback?: string
): Promise<string | undefined> {
  const templates = await listTemplates(tenantId);
  const t = templates.find((x) => x.key === key && x.kind === "ATTCos");
  return t?.body ?? fallback;
}

// Resolve a META template (name + language) by key, e.g. for sends outside
// the 24h window. Returns undefined when not configured.
export async function getMetaTemplate(
  tenantId: string,
  key: string
): Promise<{ name: string; language: string } | undefined> {
  const templates = await listTemplates(tenantId);
  const t = templates.find((x) => x.key === key && x.kind === "META");
  if (!t?.metaName) return undefined;
  return { name: t.metaName, language: t.metaLanguage ?? "id" };
}

// Extract the BODY text from Meta template components for dashboard preview
// and campaign/Baileys fallback text.
export function extractTemplateBody(components: Record<string, unknown>[]): string {
  const body = components.find((c) => c.type === "BODY" && typeof c.text === "string");
  if (body && typeof body.text === "string") return body.text;
  return "";
}

function qualityScoreText(raw: unknown): string | undefined {
  const parsed = z.object({ score: z.union([z.string(), z.number()]) }).safeParse(raw);
  return parsed.success ? String(parsed.data.score) : undefined;
}

export type MetaTemplateTarget = {
  channelId: string;
  label: string;
  wabaId: string;
  phoneNumber: string | null;
};

type ResolvedMetaTemplateTarget = MetaTemplateTarget & { config: CloudApiConfig };

async function loadMetaTemplateTargets(
  tenantId: string
): Promise<ResolvedMetaTemplateTarget[]> {
  const channels = await prisma.channel.findMany({
    where: { tenantId, provider: "CLOUD_API", status: "CONNECTED", archivedAt: null },
    select: { id: true, label: true, phoneNumber: true, config: true, wabaId: true },
    orderBy: { createdAt: "asc" },
  });
  const targets: ResolvedMetaTemplateTarget[] = [];
  for (const channel of channels) {
    const cfg = cloudApiConfigSchema.safeParse(channel.config);
    if (!cfg.success) continue;
    const wabaId = channel.wabaId ?? cfg.data.businessAccountId;
    if (!wabaId) continue;
    targets.push({
      channelId: channel.id,
      label: channel.label || channel.id,
      wabaId,
      phoneNumber: channel.phoneNumber,
      config: cfg.data,
    });
  }
  return targets;
}

// Connected Cloud API channels that can own Meta templates. Safe metadata
// only; tokens stay server-side.
export async function listMetaTemplateTargets(
  tenantId: string
): Promise<MetaTemplateTarget[]> {
  const targets = await loadMetaTemplateTargets(tenantId);
  return targets.map((t) => ({
    channelId: t.channelId,
    label: t.label,
    wabaId: t.wabaId,
    phoneNumber: t.phoneNumber,
  }));
}

export type MetaTemplateSyncSource = {
  channelId: string;
  label: string;
  wabaId: string | null;
  synced: number;
  error?: string;
};

export type MetaTemplateSyncResult = {
  synced: number;
  wabaCount: number;
  errors: string[];
  sources: MetaTemplateSyncSource[];
};

export const createMetaTemplateInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .regex(/^[a-z0-9_]+$/, "Nama template hanya huruf kecil, angka, dan underscore"),
  language: z.string().trim().min(2).max(16).default("id"),
  category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]),
  body: z.string().trim().min(1).max(1024),
  // Target connected Cloud API channel; required when the tenant has more
  // than one WABA, optional for a single-WABA tenant.
  channelId: z.string().uuid().optional(),
});
export type CreateMetaTemplateInput = z.infer<typeof createMetaTemplateInputSchema>;

// Create a Meta template on a chosen connected WABA, then sync so the
// PENDING row appears in Template Pesan immediately. Body-only templates for
// now; templates with {{variables}} are rejected here until parameter input
// is built (Meta requires example values for variables).
export async function createMetaTemplate(
  tenantId: string,
  input: CreateMetaTemplateInput
): Promise<{
  id: string;
  status: string | null;
  name: string;
  language: string;
  category: string;
  channelId: string;
  wabaId: string;
}> {
  if (input.body.includes("{{")) {
    throw new Error(
      "Template dengan variabel {{1}} belum didukung di form ini. Buat di WhatsApp Manager."
    );
  }
  const targets = await loadMetaTemplateTargets(tenantId);
  if (targets.length === 0) {
    throw new Error("Belum ada saluran Cloud API terhubung yang siap membuat template.");
  }
  let target: ResolvedMetaTemplateTarget | undefined;
  if (input.channelId) {
    target = targets.find((t) => t.channelId === input.channelId);
    if (!target) {
      throw new Error("Saluran Cloud API tujuan tidak ditemukan atau tidak terhubung.");
    }
  } else {
    const uniqueWabaIds = new Set(targets.map((t) => t.wabaId));
    if (uniqueWabaIds.size > 1) {
      throw new Error("Ada lebih dari satu saluran Cloud API terhubung. Pilih saluran tujuan.");
    }
    target = targets[0];
  }
  const created = await createCloudApiTemplate(target.config, target.wabaId, {
    name: input.name,
    language: input.language,
    category: input.category,
    body: input.body,
  });
  await syncMetaTemplates(tenantId).catch(() => undefined);
  return {
    id: created.id,
    status: created.status,
    name: input.name,
    language: input.language,
    category: input.category,
    channelId: target.channelId,
    wabaId: target.wabaId,
  };
}

export const updateMetaTemplateInputSchema = z.object({
  id: z.string().uuid(),
  body: z.string().trim().min(1).max(1024),
});
export type UpdateMetaTemplateInput = z.infer<typeof updateMetaTemplateInputSchema>;

// Meta replaces all components on edit. Swap only the BODY text and keep the
// other components; drop the BODY example because this form rejects variables.
export function replaceMetaTemplateBody(
  components: Record<string, unknown>[],
  body: string
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let replaced = false;
  for (const component of components) {
    if (component.type === "BODY") {
      if (replaced) continue;
      const next: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(component)) {
        if (key !== "example") next[key] = value;
      }
      next.text = body;
      out.push(next);
      replaced = true;
      continue;
    }
    out.push(component);
  }
  if (!replaced) out.push({ type: "BODY", text: body });
  return out;
}

function parseMetaComponents(raw?: string): Record<string, unknown>[] {
  if (!raw) return [];
  try {
    const parsed = z.array(z.record(z.unknown())).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

async function findWabaTarget(
  tenantId: string,
  wabaId: string
): Promise<ResolvedMetaTemplateTarget | undefined> {
  const targets = await loadMetaTemplateTargets(tenantId);
  return targets.find((t) => t.wabaId === wabaId);
}

// Edit a synced Meta template's BODY text through the Graph API. Meta only
// allows edits on APPROVED, REJECTED, or PAUSED templates; approved templates
// are rate limited by Meta (10 edits per 30 days, 1 per 24 hours).
export async function updateMetaTemplate(
  tenantId: string,
  input: UpdateMetaTemplateInput
): Promise<void> {
  if (input.body.includes("{{")) {
    throw new Error(
      "Template dengan variabel {{1}} belum didukung di form ini. Edit di WhatsApp Manager."
    );
  }
  const templates = await listTemplates(tenantId);
  const target = templates.find((t) => t.id === input.id);
  if (!target) throw new Error("Template tidak ditemukan.");
  if (target.kind !== "META") {
    throw new Error("Gunakan form quick message untuk mengedit template internal.");
  }
  if (!target.metaTemplateId || !target.metaWabaId || !target.metaName) {
    throw new Error("Template Meta belum lengkap. Klik Sync lalu coba lagi.");
  }
  if (!target.metaComponents) {
    throw new Error("Komponen template Meta belum tersinkron. Klik Sync lalu coba lagi.");
  }
  const status = target.metaStatus ?? "";
  if (status !== "APPROVED" && status !== "REJECTED" && status !== "PAUSED") {
    throw new Error(
      `Template berstatus ${status || "-"} tidak dapat diedit. Hanya template APPROVED, REJECTED, atau PAUSED yang dapat diedit.`
    );
  }
  const wabaTarget = await findWabaTarget(tenantId, target.metaWabaId);
  if (!wabaTarget) {
    throw new Error("Saluran Cloud API untuk WABA template ini tidak ditemukan atau tidak terhubung.");
  }
  const nextComponents = replaceMetaTemplateBody(parseMetaComponents(target.metaComponents), input.body);
  await updateCloudApiTemplate(wabaTarget.config, target.metaTemplateId, {
    components: nextComponents,
  });
  try {
    await syncMetaTemplates(tenantId);
  } catch {
    const current = await listTemplates(tenantId);
    await saveTemplates(
      tenantId,
      current.map((t) =>
        t.id === target.id
          ? { ...t, body: input.body, metaComponents: JSON.stringify(nextComponents) }
          : t
      )
    );
  }
}

// Delete a synced Meta template on its WABA by template ID, then refresh the
// local list. A failed post-delete sync still removes the local row.
export async function deleteMetaTemplate(
  tenantId: string,
  template: MessageTemplate
): Promise<void> {
  if (!template.metaWabaId || !template.metaTemplateId || !template.metaName) {
    throw new Error("Template Meta belum lengkap. Klik Sync lalu coba lagi.");
  }
  if (template.metaStatus === "DISABLED") {
    throw new Error("Template berstatus DISABLED tidak dapat dihapus di Meta.");
  }
  const wabaTarget = await findWabaTarget(tenantId, template.metaWabaId);
  if (!wabaTarget) {
    throw new Error("Saluran Cloud API untuk WABA template ini tidak ditemukan atau tidak terhubung.");
  }
  await deleteCloudApiTemplate(wabaTarget.config, template.metaWabaId, {
    id: template.metaTemplateId,
    name: template.metaName,
  });
  try {
    await syncMetaTemplates(tenantId);
  } catch {
    const current = await listTemplates(tenantId);
    await saveTemplates(
      tenantId,
      current.filter((t) => t.id !== template.id)
    );
  }
}

// Pull message templates from every connected Cloud API channel's WABA and
// replace the stored META entries with Meta's current state. Internal ATTCos
// quick messages are untouched. If one WABA fails, entries synced from that
// WABA before are preserved so a transient Graph error cannot wipe them.
export async function syncMetaTemplates(tenantId: string): Promise<MetaTemplateSyncResult> {
  const channels = await prisma.channel.findMany({
    where: {
      tenantId,
      provider: "CLOUD_API",
      status: "CONNECTED",
      archivedAt: null,
    },
    select: { id: true, label: true, config: true, wabaId: true },
    orderBy: { createdAt: "asc" },
  });
  if (channels.length === 0) {
    throw new Error("Belum ada saluran WhatsApp Cloud API yang terhubung.");
  }

  const sources: MetaTemplateSyncSource[] = [];
  const errors: string[] = [];
  const wabaTargets = new Map<
    string,
    { channelId: string; label: string; config: CloudApiConfig }
  >();
  for (const channel of channels) {
    const label = channel.label || channel.id;
    const cfg = cloudApiConfigSchema.safeParse(channel.config);
    if (!cfg.success) {
      const msg = "konfigurasi Cloud API tidak valid";
      errors.push(`${label}: ${msg}`);
      sources.push({ channelId: channel.id, label, wabaId: null, synced: 0, error: msg });
      continue;
    }
    const wabaId = channel.wabaId ?? cfg.data.businessAccountId;
    if (!wabaId) {
      const msg = "WABA ID belum diisi";
      errors.push(`${label}: ${msg}`);
      sources.push({ channelId: channel.id, label, wabaId: null, synced: 0, error: msg });
      continue;
    }
    if (!wabaTargets.has(wabaId)) {
      wabaTargets.set(wabaId, { channelId: channel.id, label, config: cfg.data });
    }
  }

  const fetchedByWaba = new Map<string, MetaMessageTemplate[]>();
  for (const [wabaId, target] of wabaTargets) {
    try {
      const templates = await listCloudApiTemplates(target.config, wabaId);
      fetchedByWaba.set(wabaId, templates);
      sources.push({
        channelId: target.channelId,
        label: target.label,
        wabaId,
        synced: templates.length,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "gagal sync";
      errors.push(`${target.label}: ${msg}`);
      sources.push({
        channelId: target.channelId,
        label: target.label,
        wabaId,
        synced: 0,
        error: msg,
      });
    }
  }
  if (fetchedByWaba.size === 0) {
    throw new Error(errors.join("; ") || "Tidak ada WABA yang bisa disinkronkan.");
  }

  const existing = await listTemplates(tenantId);
  const failedWaba = new Set(
    [...wabaTargets.keys()].filter((wabaId) => !fetchedByWaba.has(wabaId))
  );
  const merged = mergeSyncedMetaTemplates(existing, fetchedByWaba, failedWaba);
  await saveTemplates(tenantId, merged);
  let synced = 0;
  for (const templates of fetchedByWaba.values()) synced += templates.length;
  return { synced, wabaCount: fetchedByWaba.size, errors, sources };
}

// Pure merge used by syncMetaTemplates: ATTCos quick messages are preserved,
// META entries are replaced by Meta's current list, entries from failed
// WABAs are kept, and existing META ids/keys/labels survive matching by
// template id or (name, language).
export function mergeSyncedMetaTemplates(
  existing: MessageTemplate[],
  fetchedByWaba: Map<string, MetaMessageTemplate[]>,
  failedWaba: Set<string> = new Set()
): MessageTemplate[] {
  const internal = existing.filter((t) => t.kind === "ATTCos");
  const existingMeta = existing.filter((t) => t.kind === "META");
  const nextMeta: MessageTemplate[] = existingMeta.filter(
    (t) => !!t.metaWabaId && failedWaba.has(t.metaWabaId)
  );
  // Match per WABA: two WABAs can own templates with the same name/language
  // (and potentially overlapping ids), and both rows must stay independent.
  const byTemplateId = new Map(
    existingMeta
      .filter((t) => !!t.metaTemplateId)
      .map((t) => [`${t.metaWabaId ?? ""}\0${t.metaTemplateId}`, t] as const)
  );
  const byNameLang = new Map(
    existingMeta
      .filter((t) => !t.metaTemplateId && t.metaName && t.metaLanguage)
      .map((t) => [`${t.metaWabaId ?? ""}\0${t.metaName}\0${t.metaLanguage}`, t] as const)
  );
  for (const [wabaId, templates] of fetchedByWaba) {
    for (const mt of templates) {
      const prev =
        byTemplateId.get(`${wabaId}\0${mt.id}`) ??
        byNameLang.get(`${wabaId}\0${mt.name}\0${mt.language}`);
      const generatedKey = `meta_${mt.id}`.replace(/[^a-z0-9_]/gi, "_").toLowerCase().slice(0, 40);
      nextMeta.push({
        id: prev?.id ?? crypto.randomUUID(),
        key: prev?.key ?? generatedKey,
        label: prev?.label?.trim() || `${mt.name} (${mt.language})`.slice(0, 80),
        kind: "META",
        body: extractTemplateBody(mt.components) || prev?.body || "",
        metaName: mt.name,
        metaLanguage: mt.language,
        metaTemplateId: mt.id,
        metaStatus: mt.status,
        metaCategory: mt.category,
        metaComponents: JSON.stringify(mt.components).slice(0, 262144),
        metaRejectedReason:
          mt.rejected_reason && mt.rejected_reason !== "NONE"
            ? mt.rejected_reason.slice(0, 500)
            : undefined,
        metaQualityScore: qualityScoreText(mt.quality_score),
        metaWabaId: wabaId,
        metaSyncedAt: new Date().toISOString(),
      });
    }
  }
  return [...internal, ...nextMeta];
}

// System keys the platform recognizes (shown as dropdown options in the UI).
export const SYSTEM_TEMPLATE_KEYS = [
  {
    key: "session_end",
    label: "Pesan penutup sesi (otomatis saat idle 1 jam)",
    description:
      "Dikirim otomatis saat percakapan idle 1 jam sejak pesan terakhir pelanggan.",
  },
  {
    key: "agent_fallback",
    label: "Fallback saat AI gangguan",
    description:
      "Menggantikan pesan default sistem saat AI mengalami gangguan dan tidak bisa membalas.",
  },
  {
    key: "window_greeting",
    label: "Sapaan pembuka window baru",
    description:
      "Sapaan saat pelanggan memulai kembali setelah sesi sebelumnya berakhir (opsional).",
  },
] as const;

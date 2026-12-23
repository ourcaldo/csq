import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import {
  deleteMetaTemplate,
  listMetaTemplateTargets,
  listTemplates,
  saveTemplates,
  messageTemplateSchema,
  SYSTEM_TEMPLATE_KEYS,
  type MessageTemplate,
  type MetaTemplateTarget,
} from "@attcos/core/lib/message-templates";
import crypto from "crypto";

// CRUD for per-tenant message templates (Tenant.settings.messageTemplates).
// Read: any tenant user. Write: OWNER only.
// GET    → { items, systemKeys }
// PUT    → replace the whole list (simplest consistent save from the UI)
// POST   → append one template (server generates the id)
// DELETE → remove by id (query ?id=)

type ListResult = {
  items: MessageTemplate[];
  systemKeys: typeof SYSTEM_TEMPLATE_KEYS;
  metaTargets: MetaTemplateTarget[];
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ListResult | MessageTemplate>>
): Promise<void> {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (req.method === "GET") {
      if (!requirePermission(session, "template.lihat")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya akses template.");
      }
      const [items, metaTargets] = await Promise.all([
        listTemplates(tenantId),
        listMetaTemplateTargets(tenantId),
      ]);
      return res
        .status(200)
        .json(apiOk({ items, systemKeys: SYSTEM_TEMPLATE_KEYS, metaTargets }));
    }

    if (!requirePermission(session, "template.kelola")) {
      return respondError(res, "PERMISSION_DENIED", "Hanya owner.");
    }

    if (req.method === "PUT") {
      const parsed = z.array(messageTemplateSchema).safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.message);
      }
      // META templates are owned by Meta sync - a PUT can only change ATTCos
      // quick messages; existing META entries are preserved server-side.
      const incomingAttcos = parsed.data.filter((t) => t.kind === "ATTCos");
      if (incomingAttcos.some((t) => !t.body.trim())) {
        return respondError(res, "VALIDATION_ERROR", "Isi pesan wajib diisi.");
      }
      const existing = await listTemplates(tenantId);
      const metaEntries = existing.filter((t) => t.kind === "META");
      const next = [...incomingAttcos, ...metaEntries];
      await saveTemplates(tenantId, next);
      const metaTargets = await listMetaTemplateTargets(tenantId);
      return res
        .status(200)
        .json(apiOk({ items: next, systemKeys: SYSTEM_TEMPLATE_KEYS, metaTargets }));
    }

    if (req.method === "POST") {
      const base = z.object({
        key: messageTemplateSchema.shape.key,
        label: messageTemplateSchema.shape.label,
        kind: messageTemplateSchema.shape.kind,
        body: messageTemplateSchema.shape.body,
      });
      const parsed = base.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.message);
      }
      if (parsed.data.kind !== "ATTCos") {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Gunakan tombol Tambah Template Meta untuk membuat template di Meta."
        );
      }
      if (!parsed.data.body.trim()) {
        return respondError(res, "VALIDATION_ERROR", "Isi pesan wajib diisi.");
      }
      const existing = await listTemplates(tenantId);
      // One template per (key, kind): editing replaces rather than duplicates.
      const filtered = existing.filter(
        (t) => !(t.key === parsed.data.key && t.kind === parsed.data.kind)
      );
      const created: MessageTemplate = {
        ...parsed.data,
        id: crypto.randomUUID(),
      };
      await saveTemplates(tenantId, [...filtered, created]);
      return res.status(200).json(apiOk(created));
    }

    if (req.method === "DELETE") {
      const id = typeof req.query.id === "string" ? req.query.id : "";
      if (!id) return respondError(res, "VALIDATION_ERROR", "ID tidak valid.");
      const existing = await listTemplates(tenantId);
      const target = existing.find((t) => t.id === id);
      if (!target) return respondError(res, "NOT_FOUND", "Template tidak ditemukan.");
      if (target.kind === "META") {
        try {
          await deleteMetaTemplate(tenantId, target);
        } catch (err) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            err instanceof Error ? err.message : "Gagal menghapus template Meta."
          );
        }
        const [items, metaTargets] = await Promise.all([
          listTemplates(tenantId),
          listMetaTemplateTargets(tenantId),
        ]);
        return res
          .status(200)
          .json(apiOk({ items, systemKeys: SYSTEM_TEMPLATE_KEYS, metaTargets }));
      }
      const next = existing.filter((t) => t.id !== id);
      await saveTemplates(tenantId, next);
      const metaTargets = await listMetaTemplateTargets(tenantId);
      return res
        .status(200)
        .json(apiOk({ items: next, systemKeys: SYSTEM_TEMPLATE_KEYS, metaTargets }));
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}

import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import {
  createMetaTemplate,
  createMetaTemplateInputSchema,
  updateMetaTemplate,
  updateMetaTemplateInputSchema,
} from "@attcos/core/lib/message-templates";

// Create or edit a Meta message template on the tenant's connected WABA.
// Owner-only (template.kelola), same gate as template mutations and sync.
// POST creates a template (Meta reviews it asynchronously; it appears as
// PENDING after the internal sync). PUT edits the BODY of a synced template
// through the Graph API (only APPROVED, REJECTED, or PAUSED are editable).
type CreatedResult = {
  id: string;
  status: string | null;
  name: string;
  language: string;
  category: string;
  channelId: string;
  wabaId: string;
};
type UpdatedResult = { ok: true };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<CreatedResult | UpdatedResult>>
): Promise<void> {
  if (req.method !== "POST" && req.method !== "PUT") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (!requirePermission(session, "template.kelola")) {
      return respondError(res, "PERMISSION_DENIED", "Hanya owner.");
    }
    if (req.method === "PUT") {
      const parsed = updateMetaTemplateInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          parsed.error.issues[0]?.message ?? parsed.error.message
        );
      }
      try {
        await updateMetaTemplate(tenantId, parsed.data);
        return res.status(200).json(apiOk({ ok: true }));
      } catch (err) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          err instanceof Error ? err.message : "Gagal mengubah template Meta."
        );
      }
    }
    const parsed = createMetaTemplateInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? parsed.error.message
      );
    }
    try {
      const created = await createMetaTemplate(tenantId, parsed.data);
      return res.status(200).json(apiOk(created));
    } catch (err) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        err instanceof Error ? err.message : "Gagal membuat template Meta."
      );
    }
  });
}

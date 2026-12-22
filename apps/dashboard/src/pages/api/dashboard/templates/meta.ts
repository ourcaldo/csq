import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import {
  createMetaTemplate,
  createMetaTemplateInputSchema,
} from "@attcos/core/lib/message-templates";

// Create a Meta message template on the tenant's connected WABA. Owner-only
// (template.kelola), same gate as template mutations and sync. Meta reviews it
// asynchronously; the template shows up as PENDING after the internal sync.
type CreatedResult = {
  id: string;
  status: string | null;
  name: string;
  language: string;
  category: string;
  channelId: string;
  wabaId: string;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<CreatedResult>>
): Promise<void> {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (!requirePermission(session, "template.kelola")) {
      return respondError(res, "PERMISSION_DENIED", "Hanya owner.");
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

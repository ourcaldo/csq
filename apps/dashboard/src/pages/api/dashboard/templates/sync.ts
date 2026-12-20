import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import {
  syncMetaTemplates,
  type MetaTemplateSyncResult,
} from "@attcos/core/lib/message-templates";

// Pull the tenant's Meta message templates into the dashboard. Owner-only
// (template.kelola), same gate as template mutations.
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<MetaTemplateSyncResult>>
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
    try {
      const result = await syncMetaTemplates(tenantId);
      return res.status(200).json(apiOk(result));
    } catch (err) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        err instanceof Error ? err.message : "Gagal sinkron template Meta."
      );
    }
  });
}

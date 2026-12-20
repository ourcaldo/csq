import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { funnelCounts } from "@attcos/core/lib/pipeline";

// GET /api/dashboard/pipeline/funnel - per-stage deal counts (+ stage metadata)
// for the funnel cone view and conversion rates. Any authenticated member.
type FunnelStage = {
  stageId: string;
  name: string;
  order: number;
  kind: "OPENING" | "WON" | "LOST" | "NORMAL";
  count: number;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<FunnelStage[]>>
) {
  if (req.method !== "GET") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");

  if (!(await requireFeatureApi(session, res, "pipeline"))) return;
  const tenantId = requireTenant(session);
  // Audit run-4 (ungated-list-read): the catalog read key gates this route.
  if (!requirePermission(session, "pipeline.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses.");
  }


  return withTenantContext(tenantId, async () => {
    const counts = await funnelCounts(tenantId);
    return res.status(200).json(apiOk(counts));
  });
}

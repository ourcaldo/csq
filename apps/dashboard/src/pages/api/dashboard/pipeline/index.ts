import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { getOrCreatePipeline, type PipelineWithStages } from "@attcos/core/lib/pipeline";

// GET /api/dashboard/pipeline - the tenant's pipeline + stages. Lazy-seeds the
// default template on first call (so unused tenants carry no empty pipeline). Any
// authenticated member may read.
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<PipelineWithStages>>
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
    const pipeline = await getOrCreatePipeline(tenantId);
    return res.status(200).json(apiOk(pipeline));
  });
}

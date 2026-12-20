import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import prisma from "@attcos/core/lib/db";
import { withTenantContext, withTenantTransaction } from "@attcos/core/lib/tenant-context";

// PUT /api/dashboard/pipeline/stages/reorder - OWNER/STAFF. Body:
// { order: string[] } - the stage ids in the desired order. Reassigns the
// `order` field of each stage to its index (1-based) in the array. All ids must
// belong to the tenant's pipeline.
const reorderSchema = z.object({
  order: z.array(z.string().uuid()).min(1),
});

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ ok: boolean }>>
) {
  if (req.method !== "PUT") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");

  if (!(await requireFeatureApi(session, res, "pipeline"))) return;
  if (!requirePermission(session, "pipeline.kelola")) {
    return respondError(res, "PERMISSION_DENIED", "Hanya owner/staff yang dapat mengelola tahap.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const parsed = reorderSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", parsed.error.message);
    }
    const ids = parsed.data.order;

    // Verify all ids belong to the tenant in one query, then update each order.
    const stages = await prisma.stage.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true },
    });
    if (stages.length !== ids.length) {
      return respondError(res, "VALIDATION_ERROR", "Beberapa ID tahap tidak valid.");
    }

    await withTenantTransaction(tenantId, async (tx) => {
      await Promise.all(
        ids.map((stageId, i) =>
          tx.stage.update({
            where: { id: stageId },
            data: { order: i + 1 },
          })
        )
      );
    });
    return res.status(200).json(apiOk({ ok: true }));
  });
}

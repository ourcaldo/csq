import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { logHuman } from "@attcos/core/lib/audit";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// Bulk contact delete (owner request 2026-12-02: checkbox selection on the
// contacts table). Conversations survive - their contactId is SetNull.
const bulkDeleteSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
});

type BulkDeleteResult = { deleted: number };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<BulkDeleteResult>>
) {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "kontak.kelola")) {
    return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat menghapus kontak.");
  }
  const tenantId = requireTenant(session);

  const parsed = bulkDeleteSchema.safeParse(req.body);
  if (!parsed.success) {
    return respondError(res, "VALIDATION_ERROR", parsed.error.message);
  }

  return withTenantContext(tenantId, async () => {
    const result = await prisma.contact.deleteMany({
      where: { tenantId, id: { in: parsed.data.ids } },
    });
    await logHuman({
      tenantId,
      action: "contact.delete",
      entityType: "Contact",
      entityId: "bulk",
      beforeValue: { ids: parsed.data.ids, deleted: result.count },
    });
    return res.status(200).json(apiOk({ deleted: result.count }));
  });
}

import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// Non-secret channel options for the scenario channel-scope selector. Gated by
// the scenario read permission instead of saluran.lihat so a scenario builder
// can pick a channel without channel-management access.

type ScenarioChannelOption = {
  id: string;
  label: string;
  phoneNumber: string | null;
  provider: "CLOUD_API" | "BAILEYS";
  status: string;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ items: ScenarioChannelOption[] }>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!(await requireFeatureApi(session, res, "scenarios"))) return;
  if (!requirePermission(session, "skenario.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses skenario.");
  }
  if (req.method !== "GET") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const rows = await prisma.channel.findMany({
      where: { tenantId, archivedAt: null },
      select: { id: true, label: true, phoneNumber: true, provider: true, status: true },
      orderBy: { createdAt: "asc" },
    });
    const items: ScenarioChannelOption[] = rows.map((c) => ({
      id: c.id,
      label: c.label || c.phoneNumber || "Saluran",
      phoneNumber: c.phoneNumber,
      provider: c.provider,
      status: c.status,
    }));
    return res.status(200).json(apiOk({ items }));
  });
}

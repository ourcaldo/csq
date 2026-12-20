import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError, strQuery } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// Deploy an agent: mark it ACTIVE so the agent loop picks it up. OWNER-only,
// tenant-scoped. There is no external runtime to provision - the agent loop
// (services/llm-runtime.ts) drives the configured OpenAI-compatible provider
// directly, so deploying is purely a status flip.
export type DeployResult = {
  id: string;
  status: string;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<DeployResult>>
) {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "agent.kelola")) {
    return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat men-deploy agent.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const id = strQuery(req.query, "id");
    if (!id) return respondError(res, "VALIDATION_ERROR", "ID agent tidak valid.");

    const agent = await prisma.agent.findFirst({ where: { id, tenantId } });
    if (!agent) return respondError(res, "NOT_FOUND", "Agent tidak ditemukan.");

    const updated = await prisma.agent.update({
      where: { id: agent.id },
      data: { status: "ACTIVE" },
      select: { id: true, status: true },
    });

    return res.status(200).json(apiOk(updated));
  });
}

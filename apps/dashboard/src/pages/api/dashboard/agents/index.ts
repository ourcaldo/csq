import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { listToolSummaries } from "@attcos/core/tools";
import type { ToolSummary } from "@attcos/core/types/tools";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// Prisma payload shape for an Agent with its AgentCapability overrides included.
// Used on both the server (typed query input) and the client (typed response).
export type AgentWithCapabilities = Prisma.AgentGetPayload<{
  include: { capabilities: true };
}>;

type ListResult = {
  items: AgentWithCapabilities[];
  // COR-3 (PRD 16): the registry defaults so the UI can show EFFECTIVE
  // permissions (override when present, default otherwise).
  tools: ToolSummary[];
};

// POST body for creating a new agent (PRD §15.2/§19). The agent is created in
// DRAFT; activation (status -> ACTIVE) happens on Deploy, not here.
const createSchema = z.object({
  name: z.string().min(1).max(120),
  type: z.enum(["CUSTOMER_SERVICE"]).optional(),
  instructions: z.string().max(8000).optional(),
});

// List the tenant's agents with their capability overrides plus the tool
// registry defaults. OWNER+STAFF can read (the capability matrix is
// owner-editable, but staff may view). POST (create) is OWNER-only.
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ListResult | AgentWithCapabilities>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);
  // Audit run-4 (ungated-list-read): the catalog's read key gates this
  // route - a role without agent.lihat must not read this data.
  if (!requirePermission(session, "agent.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses.");
  }


  return withTenantContext(tenantId, async () => {
    if (req.method === "GET") {
      const items = await prisma.agent.findMany({
        where: { tenantId },
        include: { capabilities: true },
        orderBy: { createdAt: "asc" },
      });
      return res.status(200).json(apiOk({ items, tools: listToolSummaries() }));
    }

    if (req.method === "POST") {
      if (!requirePermission(session, "agent.kelola")) {
        return respondError(
          res,
          "PERMISSION_DENIED",
          "Tidak punya izin membuat agent."
        );
      }
      const parsed = createSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.message);
      }
      // PRD 14 amendment 2026-11-28 item 7: Plan.agentLimit caps how many
      // agents the tenant may create (NULL = unlimited; Free = 1).
      const entitlements = await getTenantEntitlements(tenantId);
      if (entitlements.agentLimit !== null) {
        const count = await prisma.agent.count({ where: { tenantId } });
        if (count >= entitlements.agentLimit) {
          return respondError(
            res,
            "PERMISSION_DENIED",
            `Paket ${entitlements.planName ?? "Free"} hanya mendukung ${entitlements.agentLimit} agen.`
          );
        }
      }
      const agent = await prisma.agent.create({
        data: {
          tenantId,
          name: parsed.data.name,
          type: parsed.data.type ?? "CUSTOMER_SERVICE",
          instructions: parsed.data.instructions ?? null,
          status: "DRAFT",
        },
        include: { capabilities: true },
      });
      return res.status(201).json(apiOk(agent));
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}

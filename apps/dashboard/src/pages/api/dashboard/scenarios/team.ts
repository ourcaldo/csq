import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import prisma from "@attcos/core/lib/db";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import type { ListResult } from "@attcos/core/types/dashboard";

// Member picker for the scenario builder's "Tugaskan" (assign) node. Unlike
// /api/dashboard/team (OWNER-only team MANAGEMENT, PRD FR-AU-005), this is a
// read-only id/name/role list for a dropdown: assigning a conversation is
// already a STAFF capability in the inbox, and STAFF can edit scenarios, so
// any authenticated member of the tenant may read it. Tenant scoping comes
// from the session (requireTenant), never the query. Explicit select - the
// passwordHash never leaves the DB. Bounded at 500: a tenant member list is
// small, and the dropdown degrades to a manual ID input past that.

export type ScenarioTeamMember = {
  id: string;
  name: string;
  isOwner: boolean;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ListResult<ScenarioTeamMember>>>
) {
  if (req.method !== "GET") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");


  if (!(await requireFeatureApi(session, res, "scenarios"))) return;
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const rows = await prisma.user.findMany({
      where: { tenantId },
      orderBy: { createdAt: "asc" },
      take: 500,
      select: { id: true, name: true, email: true, isOwner: true },
    });

    const items: ScenarioTeamMember[] = rows.map((u) => ({
      id: u.id,
      // Display label for the dropdown/node card; email keeps it identifiable
      // when a member has no name set.
      name: u.name ?? u.email,
      isOwner: u.isOwner,
    }));

    return res
      .status(200)
      .json(apiOk({ items, total: items.length, page: 1, pageSize: items.length }));
  });
}

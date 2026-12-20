import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession } from "@attcos/core/lib/auth";
import { getTenantEntitlements, getTenantUsage, monthStartUtc } from "@attcos/core/lib/entitlements";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// The tenant's plan entitlements + this month's usage. Drives the dashboard
// nav (feature visibility) and the usage counters. Read-only.

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<unknown>>
) {
  if (req.method !== "GET") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const [entitlements, usage] = await Promise.all([
      getTenantEntitlements(tenantId),
      getTenantUsage(tenantId, monthStartUtc()),
    ]);

    // Billing facts are owner-only; other members never see an overdue banner.
    const overdue = session.user.isOwner
        ? await prisma.invoice.count({
            where: { tenantId, status: "ISSUED", dueAt: { lt: new Date() } },
          })
        : 0;

    return res
      .status(200)
      .json(apiOk({ ...entitlements, usage, billingOverdue: overdue > 0 }));
  });
}

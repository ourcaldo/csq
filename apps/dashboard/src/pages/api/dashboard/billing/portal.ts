import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@csq/core/lib/auth";
import prisma from "@csq/core/lib/db";
import { requireTenant, respondError } from "@csq/core/lib/queries";
import { withTenantContext } from "@csq/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@csq/core/types/api";
import { createPolarPortalSession } from "@csq/core/lib/polar";

// PRD 35: Polar customer portal session (manage card, see invoices, cancel
// there too). OWNER-only, tenant must have a subscription.

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ url: string }>>
) {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "billing.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat mengelola langganan.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const sub = await prisma.polarSubscription.findUnique({
      where: { tenantId },
      select: { polarSubscriptionId: true },
    });
    if (!sub) {
      return respondError(res, "VALIDATION_ERROR", "Belum ada langganan online.");
    }
    try {
      const url = await createPolarPortalSession(tenantId);
      return res.status(200).json(apiOk({ url }));
    } catch (err) {
      console.error("[billing/portal] polar failed:", err);
      return respondError(res, "INTERNAL_ERROR", "Gagal membuka portal pembayaran.");
    }
  });
}

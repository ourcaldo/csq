import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@csq/core/lib/auth";
import prisma from "@csq/core/lib/db";
import { logAction } from "@csq/core/lib/audit";
import { requireTenant, respondError } from "@csq/core/lib/queries";
import { withTenantContext } from "@csq/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@csq/core/types/api";
import { setPolarCancelAtPeriodEnd } from "@csq/core/lib/polar";

// PRD 35: cancel at period end. The plan stays active until Polar's revoke
// webhook drops the tenant to Free - the UI must say "aktif sampai <tanggal>".

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ ok: boolean }>>
) {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "billing.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat membatalkan langganan.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const sub = await prisma.polarSubscription.findUnique({
      where: { tenantId },
      select: { polarSubscriptionId: true, status: true },
    });
    if (!sub) {
      return respondError(res, "VALIDATION_ERROR", "Belum ada langganan online.");
    }
    try {
      await setPolarCancelAtPeriodEnd(sub.polarSubscriptionId, true);
      await prisma.polarSubscription.update({
        where: { tenantId },
        data: { cancelAtPeriodEnd: true },
      });
      await logAction({
        tenantId,
        agentId: null,
        action: "billing.subscription_cancel_requested",
        entityType: "Tenant",
        entityId: tenantId,
        approvalStatus: "NONE",
        afterValue: { subscriptionId: sub.polarSubscriptionId },
      });
      return res.status(200).json(apiOk({ ok: true }));
    } catch (err) {
      console.error("[billing/cancel] polar failed:", err);
      return respondError(res, "INTERNAL_ERROR", "Gagal membatalkan langganan.");
    }
  });
}

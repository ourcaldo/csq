import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@csq/core/lib/auth";
import prisma from "@csq/core/lib/db";
import { logAction } from "@csq/core/lib/audit";
import { requireTenant, respondError } from "@csq/core/lib/queries";
import { withTenantContext } from "@csq/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@csq/core/types/api";
import { createPolarCheckout, polarConfigured } from "@csq/core/lib/polar";

// PRD 35: start a Polar checkout for a paid plan. OWNER-only (billing.lihat
// is the owner preset). The tenant is redirected to Polar's hosted checkout;
// the plan activates only when the subscription webhook arrives.

const schema = z.object({ planId: z.string().uuid() });

function origin(req: NextApiRequest): string {
  const proto = (req.headers["x-forwarded-proto"] as string | undefined) ?? "https";
  const host = req.headers.host ?? "csq-dashboard.onrender.com";
  return `${proto}://${host}`;
}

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
    return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat melakukan pembayaran.");
  }
  const tenantId = requireTenant(session);

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return respondError(res, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Payload tidak valid.");
  }
  if (!polarConfigured()) {
    return respondError(
      res,
      "INTERNAL_ERROR",
      "Pembayaran online belum aktif. Gunakan pengajuan upgrade manual."
    );
  }

  return withTenantContext(tenantId, async () => {
    const plan = await prisma.plan.findUnique({
      where: { id: parsed.data.planId },
      select: { id: true, name: true, polarProductId: true },
    });
    if (!plan) return respondError(res, "NOT_FOUND", "Paket tidak ditemukan.");
    if (!plan.polarProductId) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        "Paket ini belum tersedia untuk pembayaran online. Gunakan pengajuan upgrade manual."
      );
    }

    try {
      const url = await createPolarCheckout({
        productId: plan.polarProductId,
        externalCustomerId: tenantId,
        customerEmail: session.user.email ?? "",
        successUrl: `${origin(req)}/dashboard/pengaturan/paket?checkout=success`,
        metadata: { tenantId, planId: plan.id },
      });
      await logAction({
        tenantId,
        agentId: null,
        action: "billing.checkout_started",
        entityType: "Plan",
        entityId: plan.id,
        approvalStatus: "NONE",
        afterValue: { plan: plan.name, provider: "polar" },
      });
      return res.status(200).json(apiOk({ url }));
    } catch (err) {
      console.error("[billing/checkout] polar failed:", err);
      return respondError(res, "INTERNAL_ERROR", "Gagal memulai pembayaran. Coba lagi sebentar.");
    }
  });
}

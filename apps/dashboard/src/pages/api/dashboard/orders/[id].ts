import type { NextApiRequest, NextApiResponse } from "next";
import type { Prisma } from "@prisma/client";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { logHuman } from "@attcos/core/lib/audit";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { orderStatusUpdateSchema } from "@attcos/core/types/order";

type OrderWithItems = Prisma.OrderGetPayload<{
  include: { items: true; refunds: true };
}>;

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<OrderWithItems>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const { id } = req.query;
    if (typeof id !== "string") {
      return respondError(res, "VALIDATION_ERROR", "ID pesanan tidak valid.");
    }

    if (req.method === "GET") {
      // Audit 2026-11-29 M16: same read key as the list route.
      if (!requirePermission(session, "pesanan.lihat")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya akses.");
      }
      const order = await prisma.order.findFirst({
        where: { id, tenantId },
        include: { items: true, refunds: true },
      });
      if (!order) return respondError(res, "NOT_FOUND", "Pesanan tidak ditemukan.");
      return res.status(200).json(apiOk(order));
    }

    if (req.method === "PUT") {
      if (!requirePermission(session, "pesanan.kelola")) {
        return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat mengubah status pesanan.");
      }
      const parsed = orderStatusUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.message);
      }
      const existing = await prisma.order.findFirst({ where: { id, tenantId } });
      if (!existing) return respondError(res, "NOT_FOUND", "Pesanan tidak ditemukan.");
      const order = await prisma.order.update({
        where: { id },
        data: { status: parsed.data.status },
        include: { items: true, refunds: true },
      });
      await logHuman({
        tenantId,
        action: "order.update_status",
        entityType: "Order",
        entityId: id,
        beforeValue: existing,
        afterValue: order,
      });
      return res.status(200).json(apiOk(order));
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}

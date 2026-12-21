import type { NextApiRequest, NextApiResponse } from "next";
import type { Order, OrderStatus, Prisma } from "@prisma/client";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { paginate, requireTenant, respondError, strQuery } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

type OrderWithItems = Prisma.OrderGetPayload<{
  include: { items: true; refunds: true };
}>;
type ListResult = {
  items: OrderWithItems[];
  total: number;
  page: number;
  pageSize: number;
};

// String → enum lookup (avoids `as`-narrowing from a Set.has guard).
const STATUS_BY_KEY: Record<string, OrderStatus> = {
  PENDING: "PENDING",
  CONFIRMED: "CONFIRMED",
  CANCELLED: "CANCELLED",
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ListResult>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);
  // Audit run-4 (ungated-list-read): the catalog's read key gates this
  // route - a role without pesanan.lihat must not read this data.
  if (!requirePermission(session, "pesanan.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses.");
  }


  return withTenantContext(tenantId, async () => {
    if (req.method === "GET") {
      const { skip, take, page, pageSize } = paginate(req.query);
      const statusKey = strQuery(req.query, "status");
      const status = statusKey ? STATUS_BY_KEY[statusKey] : undefined;
      const customerPhone = strQuery(req.query, "customerPhone");
      const where: Prisma.OrderWhereInput = {
        tenantId,
        ...(status ? { status } : {}),
        ...(customerPhone ? { customerPhone } : {}),
      };
      const [items, total] = await Promise.all([
        prisma.order.findMany({
          where,
          skip,
          take,
          include: { items: true, refunds: true },
          orderBy: { createdAt: "desc" },
        }),
        prisma.order.count({ where }),
      ]);
      return res.status(200).json(apiOk({ items, total, page, pageSize }));
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}

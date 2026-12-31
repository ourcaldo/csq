import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import type { ListResult } from "@attcos/core/types/dashboard";
import {
  kpiMetricSchema,
  kpiPeriodSchema,
  kpiScopeSchema,
  type KpiHistoryRow,
} from "@attcos/core/types/kpi";

// Closed-period KPI history for the dedicated Riwayat Periode page. OWNER-only,
// tenant-scoped, paginated, filterable. Includes inactive targets because
// deactivation never deletes history (PRD 17.4).

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  metric: kpiMetricSchema.optional(),
  period: kpiPeriodSchema.optional(),
  scope: kpiScopeSchema.optional(),
  userId: z.string().uuid().optional(),
});

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ListResult<KpiHistoryRow>>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "kpi.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat melihat laporan KPI.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (req.method !== "GET") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", "Parameter halaman tidak valid.");
    }
    const { page, pageSize, metric, period, scope, userId } = parsed.data;
    const targetFilter = {
      ...(metric ? { metric } : {}),
      ...(period ? { period } : {}),
      ...(scope ? { scope } : {}),
      ...(userId ? { userId } : {}),
    };
    const where = {
      tenantId,
      ...(Object.keys(targetFilter).length > 0 ? { kpiTarget: targetFilter } : {}),
    };

    const [total, snapshots] = await Promise.all([
      prisma.kpiSnapshot.count({ where }),
      prisma.kpiSnapshot.findMany({
        where,
        include: {
          kpiTarget: {
            include: { user: { select: { name: true, email: true } } },
          },
        },
        orderBy: [{ periodEnd: "desc" }, { periodKey: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const items: KpiHistoryRow[] = snapshots.map((s) => {
      const meta = s.meta;
      const thresholdMinutes =
        meta &&
        typeof meta === "object" &&
        !Array.isArray(meta) &&
        typeof meta.thresholdMinutes === "number"
          ? meta.thresholdMinutes
          : null;
      return {
        id: s.id,
        kpiTargetId: s.kpiTargetId,
        periodKey: s.periodKey,
        periodStart: s.periodStart.toISOString(),
        periodEnd: s.periodEnd.toISOString(),
        actual: s.actualValue,
        target: s.targetValue,
        achieved: s.achieved,
        metric: s.kpiTarget.metric,
        period: s.kpiTarget.period,
        scope: s.kpiTarget.scope,
        userName: s.kpiTarget.user?.name ?? s.kpiTarget.user?.email ?? null,
        thresholdMinutes,
        active: s.kpiTarget.active,
      };
    });

    return res.status(200).json(apiOk({ items, total, page, pageSize }));
  });
}

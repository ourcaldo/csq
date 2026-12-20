import type { NextApiRequest, NextApiResponse } from "next";
import type { Memory, Prisma } from "@prisma/client";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { logHuman } from "@attcos/core/lib/audit";
import { paginate, requireTenant, respondError, strQuery } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { memoryCreateSchema } from "@attcos/core/types/memory";

type ListResult = {
  items: Memory[];
  total: number;
  page: number;
  pageSize: number;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ListResult | Memory>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (req.method === "GET") {
      if (!requirePermission(session, "memori.lihat")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya akses memori.");
      }
      const { skip, take, page, pageSize } = paginate(req.query);
      const agentId = strQuery(req.query, "agentId");
      const where: Prisma.MemoryWhereInput = {
        tenantId,
        ...(agentId ? { agentId } : {}),
      };
      const [items, total] = await Promise.all([
        prisma.memory.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
        prisma.memory.count({ where }),
      ]);
      return res.status(200).json(apiOk({ items, total, page, pageSize }));
    }

    // G4: create a memory from the dashboard. Upsert by (tenant, agent,
    // customer, key) so re-saving a key for the same customer updates it.
    // Every memory is customer-scoped (owner decision 2026-11-11) - the
    // caller names whose memory it is; business facts belong to the
    // knowledge base instead.
    if (req.method === "POST") {
      // Audit run-4 (memory-create-ungated): memories feed the AI agent's
      // long-term context - the create path needs memori.kelola like the
      // update/delete paths.
      if (!requirePermission(session, "memori.kelola")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya izin mengelola memori.");
      }
      const parsed = memoryCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.message);
      }
      const memory = await prisma.memory.upsert({
        where: {
          tenantId_agentId_customerPhone_key: {
            tenantId,
            agentId: parsed.data.agentId,
            customerPhone: parsed.data.customerPhone,
            key: parsed.data.key,
          },
        },
        create: {
          tenantId,
          agentId: parsed.data.agentId,
          customerPhone: parsed.data.customerPhone,
          key: parsed.data.key,
          value: parsed.data.value,
          importance: parsed.data.importance ?? "MEDIUM",
          source: "MANUAL",
        },
        update: {
          value: parsed.data.value,
          importance: parsed.data.importance ?? "MEDIUM",
        },
      });
      await logHuman({
        tenantId,
        action: "memory.create",
        entityType: "Memory",
        entityId: memory.id,
        afterValue: memory,
      });
      return res.status(201).json(apiOk(memory));
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}

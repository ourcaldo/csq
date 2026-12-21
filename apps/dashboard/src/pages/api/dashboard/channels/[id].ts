// PATCH: assign or unassign an agent to a channel (template 2026-11-22: the
// Agent form's "Saluran Terhubung" select). agentId: null detaches.
// PRD 29 section 6.1: agent binding is a config edit -> saluran.ubah
// (role-level), NOT per-channel KELOLA. Tenant-scoped; the agent must
// belong to the same tenant before the link is written.
import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { logHuman } from "@attcos/core/lib/audit";
import { requireTenant, respondError, strQuery } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

const patchSchema = z
  .object({
    agentId: z.string().uuid().nullable().optional(),
    label: z.string().trim().min(1).max(60).optional(),
  })
  .refine((v) => v.agentId !== undefined || v.label !== undefined, {
    message: "agentId atau label wajib diisi.",
  });

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ id: string; agentId: string | null; label: string }>>
) {
  if (req.method !== "PATCH") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "saluran.ubah")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya izin mengubah saluran.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const id = strQuery(req.query, "id");
    if (!id) return respondError(res, "VALIDATION_ERROR", "ID saluran tidak valid.");

    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", parsed.error.message);
    }

    const channel = await prisma.channel.findFirst({ where: { id, tenantId } });
    if (!channel) return respondError(res, "NOT_FOUND", "Saluran tidak ditemukan.");

    if (parsed.data.agentId) {
      const agent = await prisma.agent.findFirst({
        where: { id: parsed.data.agentId, tenantId },
      });
      if (!agent) return respondError(res, "NOT_FOUND", "Agent tidak ditemukan.");
    }

    const updated = await prisma.channel.update({
      where: { id: channel.id },
      data: {
        ...(parsed.data.agentId !== undefined ? { agentId: parsed.data.agentId } : {}),
        ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
      },
      select: { id: true, agentId: true, label: true },
    });

    await logHuman({
        actorEmail: session.user.email ?? undefined,
      tenantId,
      action:
        parsed.data.label !== undefined ? "channel.label_update" : "channel.agent_assign",
      entityType: "Channel",
      entityId: channel.id,
      beforeValue: { agentId: channel.agentId, label: channel.label },
      afterValue: { agentId: updated.agentId, label: updated.label },
    });

    return res.status(200).json(apiOk(updated));
  });
}

import type { NextApiRequest, NextApiResponse } from "next";
import type { Scenario } from "@prisma/client";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import prisma from "@attcos/core/lib/db";
import { logHuman } from "@attcos/core/lib/audit";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import {
  scenarioGraphSchema,
  triggerTypeSchema,
  triggerConfigSchema,
} from "@attcos/core/types/scenario";
import { validateScenarioGraph } from "@attcos/core/lib/scenario-validate";

// Single scenario: GET / PUT (edit fields) / DELETE. Activation and pause are
// separate endpoints ([id]/activate, [id]/pause) because they run graph
// validation and are OWNER-only. All writes are tenant-scoped via the session.

const updateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  channelId: z.string().uuid().nullable().optional(),
  triggerType: triggerTypeSchema.optional(),
  triggerConfig: triggerConfigSchema.optional(),
  graph: scenarioGraphSchema.optional(),
});

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<Scenario>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");

  if (!(await requireFeatureApi(session, res, "scenarios"))) return;
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const { id } = req.query;
    if (typeof id !== "string") {
      return respondError(res, "VALIDATION_ERROR", "ID scenario tidak valid.");
    }

    // Ensure the scenario belongs to this tenant on every method.
    const existing = await prisma.scenario.findFirst({ where: { id, tenantId } });
    if (!existing) {
      return respondError(res, "NOT_FOUND", "Scenario tidak ditemukan.");
    }

    if (req.method === "GET") {
      if (!requirePermission(session, "skenario.lihat")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya akses skenario.");
      }
      return res.status(200).json(apiOk(existing));
    }

    if (req.method === "PUT") {
      // Editing allowed for OWNER + STAFF (staff can build drafts).
      if (!requirePermission(session, "skenario.kelola")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak ada izin mengubah scenario.");
      }
      // Live-graph guard (audit run-1, scenario-put-live-graph-unvalidated):
      // an ACTIVE scenario executes against real customers, so its graph must
      // only change through the OWNER-gated activate transition (which runs
      // full validation). Mirrors the campaigns PUT not-live guard.
      if (existing.status === "ACTIVE") {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Scenario aktif harus dijeda dulu sebelum diubah."
        );
      }
      const parsed = updateSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Input tidak valid.");
      }
      const data = parsed.data;
      if (data.channelId) {
        const channel = await prisma.channel.findFirst({
          where: { id: data.channelId, tenantId },
          select: { id: true },
        });
        if (!channel) {
          return respondError(res, "VALIDATION_ERROR", "Saluran tidak ditemukan dalam tenant ini.");
        }
      }

      // Semantic graph validation on any graph-bearing edit (audit run-1):
      // the Zod shape parse alone let cycles/dangling nodes into stored graphs.
      if (data.graph !== undefined) {
        const graphErrors = validateScenarioGraph(data.graph, {
          cloudApi: false,
        });
        if (graphErrors.errors.length > 0) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            graphErrors.errors.join(" ")
          );
        }
      }

      // Per-trigger-type required fields must survive the update: either this
      // update's triggerConfig carries them, or the existing one already does.
      const effectiveTriggerType = data.triggerType ?? existing.triggerType;
      const existingCfg = parseExistingConfig(existing.triggerConfig);
      const effectiveTagName = data.triggerConfig?.tagName ?? existingCfg?.tagName;
      if (effectiveTriggerType === "ON_TAG_ADDED" && !effectiveTagName) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Trigger ON_TAG_ADDED memerlukan nama tag."
        );
      }
      const effectiveScheduleTime =
        data.triggerConfig?.scheduleTime ?? existingCfg?.scheduleTime;
      if (effectiveTriggerType === "ON_SCHEDULE" && !effectiveScheduleTime) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Trigger ON_SCHEDULE memerlukan jam (triggerConfig.scheduleTime, HH:MM)."
        );
      }
      const effectiveNoReply =
        data.triggerConfig?.noReplyAfterMinutes ?? existingCfg?.noReplyAfterMinutes;
      if (effectiveTriggerType === "ON_NO_REPLY" && !effectiveNoReply) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Trigger ON_NO_REPLY memerlukan durasi tanpa balasan (triggerConfig.noReplyAfterMinutes)."
        );
      }

      const updated = await prisma.scenario.update({
        where: { id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.channelId !== undefined ? { channelId: data.channelId } : {}),
          ...(data.triggerType !== undefined ? { triggerType: data.triggerType } : {}),
          ...(data.triggerConfig !== undefined ? { triggerConfig: data.triggerConfig } : {}),
          ...(data.graph !== undefined ? { graph: data.graph } : {}),
          version: { increment: 1 },
        },
      });
      await logHuman({
        tenantId,
        action: "scenario.update",
        entityType: "Scenario",
        entityId: id,
        afterValue: { name: updated.name },
      });
      return res.status(200).json(apiOk(updated));
    }

    if (req.method === "DELETE") {
      if (!requirePermission(session, "skenario.kelola")) {
        return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat menghapus scenario.");
      }
      await prisma.scenario.delete({ where: { id } });
      await logHuman({
        tenantId,
        action: "scenario.delete",
        entityType: "Scenario",
        entityId: id,
        beforeValue: { name: existing.name },
      });
      return res.status(200).json(apiOk(existing));
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}

// Extract tagName from a stored triggerConfig Json without `as`.
function parseExistingConfig(raw: unknown): {
  tagName?: string;
  scheduleTime?: string;
  scheduleDays?: number[];
  noReplyAfterMinutes?: number;
} | undefined {
  const parsed = triggerConfigSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return parsed.data;
}

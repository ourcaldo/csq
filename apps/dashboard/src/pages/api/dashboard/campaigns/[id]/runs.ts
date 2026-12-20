import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError, paginate } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import type { CampaignMessageRow, CampaignRunRow } from "@attcos/core/types/campaign";

// Run history for a campaign (plan 3.6): GET without a runId lists the runs
// with their counts; GET ?runId= returns that run's per-recipient log, paged.
// Read access: OWNER, or STAFF with the campaign permission.

// The engine writes counts as {total,sent,failed,skipped}; parse the Json
// column at the boundary (no `as`) instead of trusting the raw column type.
const runCountsSchema = z.object({
  total: z.number().optional(),
  sent: z.number().optional(),
  failed: z.number().optional(),
  skipped: z.number().optional(),
});
type RunCounts = z.infer<typeof runCountsSchema>;

function parseCounts(raw: unknown): RunCounts | null {
  const parsed = runCountsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ runs: Array<CampaignRunRow> } | { run: CampaignRunRow }>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");

  if (!(await requireFeatureApi(session, res, "campaigns"))) return;
  const tenantId = requireTenant(session);
  // Audit run-4 (ungated-list-read): the catalog's read key gates this
  // route - a role without kampanye.lihat must not read this data.
  if (!requirePermission(session, "kampanye.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses.");
  }


  return withTenantContext(tenantId, async () => {
    const { id } = req.query;
    const runId = typeof req.query.runId === "string" ? req.query.runId : undefined;
    if (typeof id !== "string") {
      return respondError(res, "VALIDATION_ERROR", "ID kampanye tidak valid.");
    }

    const campaign = await prisma.campaign.findFirst({ where: { id, tenantId } });
    if (!campaign) return respondError(res, "NOT_FOUND", "Kampanye tidak ditemukan.");

    if (req.method !== "GET") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    if (runId) {
      const { skip, take } = paginate(req.query);
      const run = await prisma.campaignRun.findFirst({
        where: { id: runId, campaignId: campaign.id, tenantId },
      });
      if (!run) return respondError(res, "NOT_FOUND", "Riwayat kirim tidak ditemukan.");
      const messages = await prisma.campaignMessage.findMany({
        where: { runId: run.id },
        orderBy: { scheduledFor: "asc" },
        skip,
        take,
      });
      // Contact names for the per-recipient log (owner request 2026-11-19:
      // the riwayat must show the name, not only the number). One lookup for
      // the whole page - contacts are keyed by phone.
      const phones = [...new Set(messages.map((m) => m.phone.split("@")[0]))];
      const contacts = phones.length
        ? await prisma.contact.findMany({
            where: { tenantId, phone: { in: phones } },
            select: { phone: true, name: true },
          })
        : [];
      const nameByPhone = new Map(contacts.map((c) => [c.phone, c.name]));
      return res.status(200).json(
        apiOk({
          run: {
            id: run.id,
            startedAt: run.startedAt.toISOString(),
            finishedAt: run.finishedAt?.toISOString() ?? null,
            counts: parseCounts(run.counts),
            messages: messages.map((m) => ({
              id: m.id,
              phone: m.phone,
              status: m.status === "SENT" ? "SENT" : m.status === "FAILED" ? "FAILED" : m.status === "SKIPPED" ? "SKIPPED" : "PENDING",
              scheduledFor: m.scheduledFor.toISOString(),
              sentAt: m.sentAt?.toISOString() ?? null,
              reason: m.reason,
              contactName: nameByPhone.get(m.phone.split("@")[0]) ?? null,
            })),
          },
        })
      );
    }

    const runs = await prisma.campaignRun.findMany({
      where: { campaignId: campaign.id, tenantId },
      orderBy: { startedAt: "desc" },
      take: 50,
    });
    return res.status(200).json(
      apiOk({
        runs: runs.map((r) => ({
          id: r.id,
          startedAt: r.startedAt.toISOString(),
          finishedAt: r.finishedAt?.toISOString() ?? null,
          counts: parseCounts(r.counts),
        })),
      })
    );
  });
}

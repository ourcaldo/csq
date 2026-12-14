import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@csq/core/lib/db";
import { apiError, apiOk, type ApiResponse } from "@csq/core/types/api";
import { requireAdmin } from "@/lib/admin-auth";
import { systemRaw, withSystemContext } from "@csq/core/lib/tenant-context";
import { FREE_ENTITLEMENTS } from "@csq/core/lib/entitlements";

// Usage metering (PRD 14). Credits come from the AiCreditUsage ledger, MAU
// from unique inbound senders this month, channels from CONNECTED rows only.
// Derived at read time except the ledger, which is the billing truth.

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<unknown>>
) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  return withSystemContext(async () => {
    if (req.method !== "GET") {
      return res.status(405).json(apiError("METHOD_NOT_ALLOWED", "Method not allowed"));
    }

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const [tenants, creditRows, mediaBytes, staffCounts, channelCounts, agentCounts, mauRows, llmRows] =
      await Promise.all([
        prisma.tenant.findMany({
          orderBy: { createdAt: "asc" },
          include: {
            plan: {
              select: {
                name: true,
                aiCreditsPerMonth: true,
                mauLimit: true,
                staffLimit: true,
                channelLimit: true,
                agentLimit: true,
                mediaBytesLimit: true,
              },
            },
          },
        }),
        prisma.aiCreditUsage.groupBy({
          by: ["tenantId", "source"],
          where: { createdAt: { gte: monthStart } },
          _sum: { credits: true },
        }),
        prisma.mediaAsset.groupBy({ by: ["tenantId"], _sum: { byteSize: true } }),
        prisma.user.groupBy({
          by: ["tenantId"],
          where: { isOwner: false },
          _count: { id: true },
        }),
        prisma.channel.groupBy({
          by: ["tenantId"],
          where: { status: "CONNECTED" },
          _count: { id: true },
        }),
        prisma.agent.groupBy({ by: ["tenantId"], _count: { id: true } }),
        systemRaw(
          prisma.$queryRaw<{ tenantId: string; count: bigint }[]>`
            SELECT m."tenantId", count(DISTINCT c."customerPhone") AS count
            FROM "Message" m
            JOIN "Conversation" c ON c.id = m."conversationId"
            WHERE m.direction = 'INBOUND'
              AND m."createdAt" >= ${monthStart}
            GROUP BY m."tenantId"
          `
        ),
        // LLM cost (PRD 33): one groupBy gives both the platform totals and
        // the per-tenant costIdr sum. CostUsd rides along for the totals.
        prisma.llmUsage.groupBy({
          by: ["tenantId", "source"],
          where: { createdAt: { gte: monthStart } },
          _count: true,
          _sum: { costIdr: true, costUsd: true },
        }),
      ]);

    const mediaMap = new Map(mediaBytes.map((m) => [m.tenantId, m._sum.byteSize ?? 0]));
    const staffMap = new Map(staffCounts.map((s) => [s.tenantId, s._count.id]));
    const channelMap = new Map(channelCounts.map((c) => [c.tenantId, c._count.id]));
    const agentMap = new Map(agentCounts.map((a) => [a.tenantId, a._count.id]));
    const mauMap = new Map(mauRows.map((r) => [r.tenantId, Number(r.count)]));
    const replyMap = new Map<string, number>();
    const scenarioMap = new Map<string, number>();
    for (const row of creditRows) {
      const credits = row._sum.credits ?? 0;
      if (row.source === "REPLY") replyMap.set(row.tenantId, credits);
      if (row.source === "SCENARIO_MODULE") scenarioMap.set(row.tenantId, credits);
    }

    const llmCostByTenant = new Map<string, number>();
    let llmCostIdr = 0;
    let llmCostUsd = 0;
    let llmCalls = 0;
    let llmAgentCostIdr = 0;
    for (const row of llmRows) {
      const costIdr = row._sum.costIdr ? row._sum.costIdr.toNumber() : 0;
      llmCostIdr += costIdr;
      llmCostUsd += row._sum.costUsd ? row._sum.costUsd.toNumber() : 0;
      llmCalls += row._count;
      if (row.source === "AGENT_CALL") llmAgentCostIdr += costIdr;
      llmCostByTenant.set(row.tenantId, (llmCostByTenant.get(row.tenantId) ?? 0) + costIdr);
    }
    const replyTotal = Array.from(replyMap.values()).reduce((s, v) => s + v, 0);
    const llm = {
      costIdr: llmCostIdr,
      costUsd: llmCostUsd,
      calls: llmCalls,
      costPerReply: replyTotal > 0 ? llmAgentCostIdr / replyTotal : null,
    };

    // Platform-wide messages per day for the last 30 days (the overview chart).
    const DAYS = 30;
    const dailyStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (DAYS - 1))
    );
    const dailyRows = await systemRaw(
      prisma.$queryRaw<{ day: Date; count: bigint }[]>`
        SELECT date_trunc('day', "createdAt") AS day, count(*) AS count
        FROM "Message"
        WHERE "createdAt" >= ${dailyStart}
        GROUP BY 1
        ORDER BY 1
      `
    );
    const dailyMap = new Map(
      dailyRows.map((r) => [r.day.toISOString().slice(0, 10), Number(r.count)])
    );
    const daily = Array.from({ length: DAYS }, (_, i) => {
      const d = new Date(dailyStart);
      d.setUTCDate(d.getUTCDate() + i);
      const key = d.toISOString().slice(0, 10);
      return { date: key, count: dailyMap.get(key) ?? 0 };
    });

    // ADM-4 (PRD 16): platform KPIs - total users, 24h/7d volume, command
    // queue depth, and scheduler lease freshness. Plain prisma counts are
    // safe here: this whole handler runs inside withSystemContext.
    const cutoff24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const cutoff7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [users, messages24h, conversations24h, messages7d, conversations7d, commandQueue, tickLocks] =
      await Promise.all([
        prisma.user.count(),
        prisma.message.count({ where: { createdAt: { gte: cutoff24h } } }),
        prisma.conversation.count({ where: { createdAt: { gte: cutoff24h } } }),
        prisma.message.count({ where: { createdAt: { gte: cutoff7d } } }),
        prisma.conversation.count({ where: { createdAt: { gte: cutoff7d } } }),
        prisma.channelCommand.count({ where: { status: "PENDING" } }),
        prisma.systemLock.findMany({
          where: { key: { in: ["campaign-tick", "scenario-tick", "sheets-sync"] } },
        }),
      ]);
    // Ticks are run-and-release locks: rows exist only while running or when
    // a tick crashed inside its TTL. lastTickAt null = no stale tick, and
    // that is the healthy case.
    const tickLast = tickLocks.reduce((max, l) => Math.max(max, l.updatedAt.getTime()), 0);
    const kpis = {
      users,
      messages24h,
      conversations24h,
      messages7d,
      conversations7d,
      commandQueue,
      tickFreshness: {
        lastTickAt: tickLast > 0 ? new Date(tickLast).toISOString() : null,
        heldLeases: tickLocks.filter((l) => l.lockedUntil > now).length,
        staleLeases: tickLocks.filter((l) => l.lockedUntil <= now).length,
      },
    };

    const items = tenants.map((t) => {
      const agentReplies = replyMap.get(t.id) ?? 0;
      const scenarioCredits = scenarioMap.get(t.id) ?? 0;
      const creditsUsed = agentReplies + scenarioCredits;
      // A planless tenant runs on the Free tier (owner request 2026-12-14:
      // the table shows the real limits in force, not blanks). On a plan,
      // NULL still means unlimited.
      const creditsLimit = t.plan
        ? t.plan.aiCreditsPerMonth
        : FREE_ENTITLEMENTS.aiCreditsPerMonth;
      const mau = mauMap.get(t.id) ?? 0;
      const mauLimit = t.plan ? t.plan.mauLimit : FREE_ENTITLEMENTS.mauLimit;
      const staff = staffMap.get(t.id) ?? 0;
      const staffLimit = t.plan ? t.plan.staffLimit : FREE_ENTITLEMENTS.staffLimit;
      const channelCount = channelMap.get(t.id) ?? 0;
      const channelLimit = t.plan ? t.plan.channelLimit : FREE_ENTITLEMENTS.channelLimit;
      const agentCount = agentMap.get(t.id) ?? 0;
      const agentLimit = t.plan ? t.plan.agentLimit : FREE_ENTITLEMENTS.agentLimit;
      const mediaLimit = t.plan ? t.plan.mediaBytesLimit : FREE_ENTITLEMENTS.mediaBytesLimit;

      return {
        tenantId: t.id,
        tenantName: t.name,
        planName: t.plan?.name ?? null,
        planId: t.planId,
        // Owner request 2026-12-14: the overdue stash is visible to operators.
        overduePlanId: t.overduePlanId,
        mau,
        mauLimit,
        mauOver: mauLimit !== null && mau > mauLimit,
        agentReplies,
        scenarioCredits,
        creditsUsed,
        creditsLimit,
        creditsOver: creditsLimit !== null && creditsUsed > creditsLimit,
        staff,
        staffLimit,
        staffOver: staffLimit !== null && staff > staffLimit,
        channelCount,
        channelLimit,
        channelOver: channelLimit !== null && channelCount > channelLimit,
        agentCount,
        agentLimit,
        agentOver: agentLimit !== null && agentCount > agentLimit,
        mediaBytes: mediaMap.get(t.id) ?? 0,
        mediaLimit,
        mediaOver: mediaLimit !== null && (mediaMap.get(t.id) ?? 0) > mediaLimit,
        llmCostIdr: llmCostByTenant.get(t.id) ?? 0,
      };
    });

    return res
      .status(200)
      .json(apiOk({ items, monthStart: monthStart.toISOString(), daily, kpis, llm }));

  });
}

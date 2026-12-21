import type { NextApiRequest, NextApiResponse } from "next";
import {
  Prisma,
  type ChannelProvider,
  type ConversationStatus,
} from "@prisma/client";
import { getAuthSession } from "@attcos/core/lib/auth";
import { visibleChannelIds } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError, strQuery } from "@attcos/core/lib/queries";
import { tenantRaw, withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import type {
  OverviewChannel,
  OverviewConversationRow,
  OverviewHandledBy,
  OverviewLabelItem,
  OverviewMauPoint,
  OverviewProvider,
  OverviewReport,
  OverviewSourceItem,
  OverviewStatusItem,
} from "@attcos/core/types/overview";

// Ringkasan executive report: conversation totals, daily new/returning series,
// channel source, resolution rate, labels, monthly active customers, status
// breakdown, period performance and the newest conversation rows. Every number
// is computed from tenant data scoped to the user's visible channels.

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;

function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function providerLabel(provider: ChannelProvider): string {
  return provider === "CLOUD_API" ? "WhatsApp Resmi" : "WhatsApp Pribadi";
}

function displayPhone(contactPhone: string | null, customerPhone: string): string {
  if (contactPhone) return contactPhone;
  return customerPhone.split("@")[0] ?? customerPhone;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<OverviewReport>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (req.method !== "GET") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const tenantId = requireTenant(session);

  const toDay = isoDay(new Date());
  const defaultFrom = isoDay(new Date(Date.now() - 6 * DAY_MS));
  const fromRaw = strQuery(req.query, "from") ?? defaultFrom;
  const toRaw = strQuery(req.query, "to") ?? toDay;
  const fromDay = parseDay(fromRaw);
  const toDayParsed = parseDay(toRaw);
  if (!fromDay || !toDayParsed) {
    return respondError(res, "VALIDATION_ERROR", "Format tanggal tidak valid.");
  }
  if (fromDay.getTime() > toDayParsed.getTime()) {
    return respondError(res, "VALIDATION_ERROR", "Rentang tanggal tidak valid.");
  }
  const rangeDays = Math.floor((toDayParsed.getTime() - fromDay.getTime()) / DAY_MS) + 1;
  if (rangeDays > MAX_RANGE_DAYS) {
    return respondError(res, "VALIDATION_ERROR", "Rentang tanggal maksimal 366 hari.");
  }
  const fromDate = new Date(`${fromRaw}T00:00:00.000Z`);
  const toDate = new Date(`${toRaw}T23:59:59.999Z`);

  const handledRaw = strQuery(req.query, "handledBy");
  const handledBy: OverviewHandledBy =
    handledRaw === "ai" || handledRaw === "human" ? handledRaw : "all";
  const channelFilterId = strQuery(req.query, "channelId");

  return withTenantContext(tenantId, async () => {
    const visible = await visibleChannelIds(session);
    // null = unrestricted (owner / Akses Penuh). A specific filter narrows
    // the list; an inaccessible filter becomes an empty set.
    let channelIds: string[] | null = visible;
    if (channelFilterId) {
      channelIds =
        visible === null
          ? [channelFilterId]
          : visible.includes(channelFilterId)
            ? [channelFilterId]
            : [];
    }
    const channelWhere: Prisma.ConversationWhereInput =
      channelIds === null ? {} : { channelId: { in: channelIds } };
    const handlerWhere: Prisma.ConversationWhereInput =
      handledBy === "ai"
        ? { assignedAgentId: { not: null } }
        : handledBy === "human"
          ? { assigneeUserId: { not: null } }
          : {};
    const rangeWhere: Prisma.ConversationWhereInput = {
      tenantId,
      ...channelWhere,
      ...handlerWhere,
      createdAt: { gte: fromDate, lte: toDate },
    };

    const channelSql =
      channelIds === null
        ? Prisma.empty
        : channelIds.length === 0
          ? Prisma.sql` AND FALSE`
          : Prisma.sql` AND c."channelId" IN (${Prisma.join(channelIds)})`;
    const handlerSql =
      handledBy === "ai"
        ? Prisma.sql` AND c."assignedAgentId" IS NOT NULL`
        : handledBy === "human"
          ? Prisma.sql` AND c."assigneeUserId" IS NOT NULL`
          : Prisma.empty;

    const mauEnd = new Date(Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth() + 1, 1));
    const mauStart = new Date(Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth() - 5, 1));
    const mauMonths: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth() - i, 1));
      mauMonths.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    }

    const messageWhere: Prisma.MessageWhereInput = {
      tenantId,
      isInternal: false,
      createdAt: { gte: fromDate, lte: toDate },
      conversation: { is: { tenantId, ...channelWhere, ...handlerWhere } },
    };

    const [
      channels,
      dailyRows,
      statusGroups,
      sourceGroups,
      labelRows,
      mauRows,
      messageGroups,
      orderAgg,
      recentRows,
    ] = await Promise.all([
      prisma.channel.findMany({
        where: { tenantId, ...(visible === null ? {} : { id: { in: visible } }) },
        select: { id: true, label: true, provider: true, archivedAt: true },
        orderBy: { createdAt: "asc" },
      }),
      tenantRaw(
        tenantId,
        prisma.$queryRaw<Array<{ day: string; newCount: number; returningCount: number }>>`
          SELECT to_char(date_trunc('day', c."createdAt" AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
                 COUNT(*) FILTER (WHERE NOT EXISTS (
                   SELECT 1 FROM "Conversation" p
                   WHERE p."tenantId" = c."tenantId"
                     AND p."customerPhone" = c."customerPhone"
                     AND p."createdAt" < ${fromDate}
                 ))::int AS "newCount",
                 COUNT(*) FILTER (WHERE EXISTS (
                   SELECT 1 FROM "Conversation" p
                   WHERE p."tenantId" = c."tenantId"
                     AND p."customerPhone" = c."customerPhone"
                     AND p."createdAt" < ${fromDate}
                 ))::int AS "returningCount"
          FROM "Conversation" c
          WHERE c."tenantId" = ${tenantId}
            AND c."createdAt" >= ${fromDate}
            AND c."createdAt" <= ${toDate}
            ${channelSql}${handlerSql}
          GROUP BY 1
          ORDER BY 1
        `
      ),
      prisma.conversation.groupBy({
        by: ["status"],
        where: rangeWhere,
        _count: { id: true },
      }),
      prisma.conversation.groupBy({
        by: ["channelId"],
        where: rangeWhere,
        _count: { id: true },
      }),
      tenantRaw(
        tenantId,
        prisma.$queryRaw<OverviewLabelItem[]>`
          SELECT t.name, t.color, COUNT(*)::int AS count
          FROM "ConversationTag" ct
          JOIN "Tag" t ON t.id = ct."tagId"
          JOIN "Conversation" c ON c.id = ct."conversationId"
          WHERE ct."tenantId" = ${tenantId}
            AND c."createdAt" >= ${fromDate}
            AND c."createdAt" <= ${toDate}
            ${channelSql}${handlerSql}
          GROUP BY t.name, t.color
          ORDER BY count DESC, t.name ASC
          LIMIT 8
        `
      ),
      tenantRaw(
        tenantId,
        prisma.$queryRaw<Array<{ month: string; active: number }>>`
          SELECT to_char(date_trunc('month', m."createdAt" AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,
                 COUNT(DISTINCT c."customerPhone")::int AS active
          FROM "Message" m
          JOIN "Conversation" c ON c.id = m."conversationId"
          WHERE m."tenantId" = ${tenantId}
            AND m."isInternal" = false
            AND m."createdAt" >= ${mauStart}
            AND m."createdAt" < ${mauEnd}
            ${channelSql}${handlerSql}
          GROUP BY 1
          ORDER BY 1
        `
      ),
      prisma.message.groupBy({
        by: ["senderType"],
        where: messageWhere,
        _count: { id: true },
      }),
      prisma.order.aggregate({
        where: { tenantId, createdAt: { gte: fromDate, lte: toDate } },
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      prisma.conversation.findMany({
        where: rangeWhere,
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          customerPhone: true,
          status: true,
          createdAt: true,
          lastMessageAt: true,
          contact: { select: { name: true, phone: true } },
          channel: { select: { label: true, provider: true } },
          assignedAgent: { select: { name: true } },
          assignee: { select: { name: true, email: true } },
          _count: { select: { messages: true } },
        },
      }),
    ]);

    const channelMap = new Map(channels.map((c) => [c.id, c]));
    const channelOptions: OverviewChannel[] = channels
      .filter((c) => !c.archivedAt)
      .map((c) => ({ id: c.id, label: c.label, provider: c.provider }));

    const dailyMap = new Map(dailyRows.map((r) => [r.day, r]));
    const daily: OverviewReport["daily"] = [];
    for (let t = fromDate.getTime(); t <= toDate.getTime(); t += DAY_MS) {
      const key = isoDay(new Date(t));
      const row = dailyMap.get(key);
      daily.push({
        date: key,
        newConversations: row?.newCount ?? 0,
        returningConversations: row?.returningCount ?? 0,
      });
    }
    const newConversations = daily.reduce((s, d) => s + d.newConversations, 0);
    const returningConversations = daily.reduce((s, d) => s + d.returningConversations, 0);
    const conversations = newConversations + returningConversations;

    const statusCounts: Record<ConversationStatus, number> = {
      OPEN: 0,
      PENDING: 0,
      RESOLVED: 0,
    };
    for (const g of statusGroups) statusCounts[g.status] = g._count.id;
    const statusOrder: ConversationStatus[] = ["OPEN", "PENDING", "RESOLVED"];
    const statuses: OverviewStatusItem[] = statusOrder.map((status) => ({
      status,
      count: statusCounts[status],
    }));
    const resolved = statusCounts.RESOLVED;
    const resolutionRate =
      conversations > 0 ? Math.round((resolved / conversations) * 1000) / 10 : 0;

    const sources: OverviewSourceItem[] = sourceGroups
      .map((g) => {
        const ch = channelMap.get(g.channelId);
        const provider: ChannelProvider = ch?.provider ?? "CLOUD_API";
        return {
          channelId: g.channelId,
          label: ch?.label || providerLabel(provider),
          provider,
          count: g._count.id,
        };
      })
      .sort((a, b) => b.count - a.count);

    const labelCount = labelRows.reduce((s, l) => s + l.count, 0);

    const mauMap = new Map(mauRows.map((r) => [r.month, r.active]));
    const mau: OverviewMauPoint[] = mauMonths.map((month) => ({
      month,
      active: mauMap.get(month) ?? 0,
    }));

    let messages = 0;
    let aiReplies = 0;
    let humanReplies = 0;
    for (const g of messageGroups) {
      const count = g._count.id;
      messages += count;
      if (g.senderType === "AGENT") aiReplies += count;
      if (g.senderType === "HUMAN") humanReplies += count;
    }

    const recent: OverviewConversationRow[] = recentRows.map((c) => {
      const provider: ChannelProvider = c.channel.provider;
      return {
        id: c.id,
        customerName: c.contact?.name ?? null,
        phone: displayPhone(c.contact?.phone ?? null, c.customerPhone),
        channelLabel: c.channel.label || providerLabel(provider),
        provider,
        status: c.status,
        handler: c.assignee
          ? c.assignee.name ?? c.assignee.email
          : c.assignedAgent
            ? `AI: ${c.assignedAgent.name}`
            : "-",
        messageCount: c._count.messages,
        createdAt: c.createdAt.toISOString(),
        lastMessageAt: c.lastMessageAt ? c.lastMessageAt.toISOString() : null,
      };
    });

    const report: OverviewReport = {
      range: { from: fromRaw, to: toRaw },
      channels: channelOptions,
      totals: {
        conversations,
        newConversations,
        returningConversations,
        resolved,
        resolutionRate,
        labelCount,
      },
      daily,
      sources,
      labels: labelRows,
      mau,
      statuses,
      performance: {
        messages,
        aiReplies,
        humanReplies,
        orders: orderAgg._count._all,
        orderValue: orderAgg._sum.totalAmount ? Number(orderAgg._sum.totalAmount) : 0,
      },
      recent,
    };
    return res.status(200).json(apiOk(report));
  });
}

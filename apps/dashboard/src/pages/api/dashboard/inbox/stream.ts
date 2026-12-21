import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { visibleChannelIds } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError, strQuery } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { acquireStreamSlot } from "@/lib/sse-limit";

// Server-Sent Events stream of new messages for a conversation (plan 7.7).
// OWNER + STAFF, tenant-scoped. Polls Postgres every few seconds and pushes
// any messages newer than the last-seen timestamp as SSE `data` events. A
// periodic comment heartbeat keeps proxies from dropping the idle connection.
// True push would use Postgres LISTEN/NOTIFY; polling is the MVP choice
// (no Redis/queue per PRD §23A).

const POLL_INTERVAL_MS = 3000;
const HEARTBEAT_INTERVAL_MS = 15000;
// Safety valve so the set can never grow unboundedly on a very long-lived
// stream; clearing at worst re-emits a few rows once, which the client's
// idempotent refetch absorbs.
const MAX_TRACKED_IDS = 1000;

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).send("Method Not Allowed");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "inbox.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Akses inbox ditolak.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const conversationId = strQuery(req.query, "conversationId");
    if (!conversationId) {
      return respondError(res, "VALIDATION_ERROR", "conversationId diperlukan.");
    }

    // Audit run-4 (inbox-sse-no-channel-scope): the stream is scoped to the
    // user's visible channels like every sibling inbox route - a user with
    // no grants must not read any conversation through it.
    const visible = await visibleChannelIds(session);
    const channelScope = visible ? { channelId: { in: visible } } : {};

    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId, ...channelScope },
    });
    if (!conversation) {
      return respondError(res, "NOT_FOUND", "Percakapan tidak ditemukan.");
    }

    // Audit 2026-11-29 L21: each tab opens its own poller; cap per user.
    const releaseSlot = acquireStreamSlot(session.user.id);
    if (!releaseSlot) {
      return respondError(
        res,
        "RATE_LIMITED",
        "Terlalu banyak tab percakapan terbuka (maksimal 3). Tutup tab lain lalu muat ulang."
      );
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const sentIds = new Set<string>();
    let closed = false;

    const poll = setInterval(async () => {
      if (closed) return;
      try {
        // Newest-first dedupe: inbound rows carry the WhatsApp timestamp,
        // which can lag server time or arrive out of order, so a time cursor
        // can silently skip them. Emit the latest slice and track ids.
        const msgs = await prisma.message.findMany({
          where: { conversationId, tenantId },
          orderBy: { createdAt: "desc" },
          take: 50,
        });
        for (const m of [...msgs].reverse()) {
          if (sentIds.has(m.id)) continue;
          sentIds.add(m.id);
          res.write(`data: ${JSON.stringify(m)}\n\n`);
        }
        if (sentIds.size > MAX_TRACKED_IDS) sentIds.clear();
      } catch {
        // Swallow transient DB errors; next tick retries.
      }
    }, POLL_INTERVAL_MS);

    const heartbeat = setInterval(() => {
      if (closed) return;
      res.write(`:heartbeat\n\n`);
    }, HEARTBEAT_INTERVAL_MS);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(poll);
      clearInterval(heartbeat);
      releaseSlot();
      if (!res.writableEnded) res.end();
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
  });
}

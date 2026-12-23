import prisma from "@attcos/core/lib/db";
import type { Channel, OutboundMessage, OutboundSource } from "@prisma/client";
import { getProvider } from "@attcos/core/lib/whatsapp-provider";
import { withSystemLock } from "@attcos/core/lib/system-lock";
import { publicMediaUrl } from "@attcos/core/lib/media-url";
import {
  withSystemContext,
  withTenantContext,
} from "@attcos/core/lib/tenant-context";

// Outbound send queue (PRD 23C Phase 6). Web processes (the dashboard) no
// longer hold WhatsApp sockets, so every send a dashboard route initiates
// becomes an OutboundMessage row that the worker drains. Sends initiated
// inside the worker itself (agent replies from Baileys inbound, scenario
// nodes, session-close, campaign engine) still send in-process where the
// socket lives - only sends from socket-less processes enqueue.
//
// Postgres-as-queue, same pattern as CampaignMessage: no Redis (stack
// constraint). The bounded await below keeps the dashboard routes' old
// synchronous UX (send + confirm in one request) at the cost of one drain
// interval (worker polls every 2s) of extra latency.

const TERMINAL: ReadonlySet<string> = new Set(["SENT", "FAILED", "CANCELLED"]);

// M4: a SENDING row whose drain died (worker crash) never resets itself. The
// reaper at drain start fails anything claimed longer ago than this window; a
// live drain's rows are younger and untouched.
const STALE_SENDING_MS = 5 * 60 * 1000;

// M4: the drain lock must outlive a worst-case tick. The drain sends up to 20
// rows per pass, each a provider call bounded by ~15s of network timeouts.
const OUTBOX_DRAIN_LOCK_TTL_SECONDS = 300;

export async function enqueueOutbound(input: {
  tenantId: string;
  channelId: string;
  to: string;
  body?: string;
  templateName?: string;
  language?: string;
  mediaId?: string;
  filename?: string;
  replyToWaMessageId?: string;
  replyToFromMe?: boolean;
  replyToBody?: string;
  // M5: optional caller idempotency key. The partial unique index
  // (tenantId, idempotencyKey) makes a duplicate enqueue throw P2002 - the
  // caller re-reads the first attempt's row and returns its state.
  idempotencyKey?: string;
  source: OutboundSource;
}): Promise<string> {
  const row = await prisma.outboundMessage.create({
    data: {
      tenantId: input.tenantId,
      channelId: input.channelId,
      toJid: input.to,
      body: input.body ?? null,
      templateName: input.templateName ?? null,
      language: input.language ?? null,
      mediaId: input.mediaId ?? null,
      filename: input.filename ?? null,
      replyToWaMessageId: input.replyToWaMessageId ?? null,
      replyToFromMe: input.replyToFromMe ?? null,
      replyToBody: input.replyToBody ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      source: input.source,
    },
    select: { id: true },
  });
  return row.id;
}

// Bounded poll for a row's terminal status. On timeout, try to CANCEL a row
// that is still QUEUED (worker down - nothing was sent) and report CANCELLED.
// M4/M5: a row already claimed (SENDING) is NOT cancellable - the worker may
// still deliver it - so the caller gets the row's true current state instead
// of a lie about a send that may still happen.
export async function awaitOutbound(
  id: string,
  timeoutMs = 20_000
): Promise<{ status: string; waMessageId: string | null; error: string | null }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await prisma.outboundMessage.findUnique({
      where: { id },
      select: { status: true, waMessageId: true, error: true },
    });
    if (row && TERMINAL.has(row.status)) {
      return { status: row.status, waMessageId: row.waMessageId, error: row.error };
    }
    if (Date.now() >= deadline) {
      if (row && row.status === "QUEUED") {
        const cancelled = await prisma.outboundMessage
          .updateMany({ where: { id, status: "QUEUED" }, data: { status: "CANCELLED" } })
          .catch(() => undefined);
        if (cancelled?.count === 1) {
          return {
            status: "CANCELLED",
            waMessageId: null,
            error: "Send timed out - worker tidak merespons.",
          };
        }
        // Lost the cancel race to a claim: report what the row actually is.
        const fresh = await prisma.outboundMessage.findUnique({
          where: { id },
          select: { status: true, waMessageId: true, error: true },
        });
        return {
          status: fresh?.status ?? "UNKNOWN",
          waMessageId: fresh?.waMessageId ?? null,
          error: fresh?.error ?? "Send timed out - worker tidak merespons.",
        };
      }
      return { status: row?.status ?? "UNKNOWN", waMessageId: row?.waMessageId ?? null, error: "Send timed out - worker tidak merespons." };
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

// Drain one batch of queued sends. Worker-only (it owns the providers); the
// system lock keeps a second worker boot from double-draining.
export async function drainOutbox(): Promise<void> {
  await withSystemLock("outbox-drain", OUTBOX_DRAIN_LOCK_TTL_SECONDS, async () => {
    // M4 reaper: a wedged SENDING row (drain died mid-send) is FAILED with a
    // reason so it is visible in the dashboard instead of stuck forever.
    await withSystemContext(async () =>
      prisma.outboundMessage.updateMany({
        where: {
          status: "SENDING",
          updatedAt: { lt: new Date(Date.now() - STALE_SENDING_MS) },
        },
        data: {
          status: "FAILED",
          error: "Worker hilang saat mengirim - row direset oleh reaper.",
        },
      })
    );
    const rows: OutboundMessage[] = await withSystemContext(async () =>
      prisma.outboundMessage.findMany({
        where: {
          status: "QUEUED",
          // SEC-4 (PRD 16) amendment 2026-11-28: a suspended tenant's rows are
          // held, not failed - they deliver after reactivation. Filtering at
          // the query keeps them QUEUED and keeps the drain from spinning on
          // rows it would skip.
          tenant: { status: { not: "SUSPENDED" } },
        },
        orderBy: { createdAt: "asc" },
        take: 20,
      })
    );
    for (const row of rows) {
      await withTenantContext(row.tenantId, async () => {
        // M4: conditional claim - only a QUEUED row flips to SENDING. Zero
        // rows means another drain already owns it; skip without sending.
        const claimed = await prisma.outboundMessage.updateMany({
          where: { id: row.id, status: "QUEUED" },
          data: { status: "SENDING" },
        });
        if (claimed.count !== 1) return;
        try {
          const channel: Channel | null = await prisma.channel.findUnique({
            where: { id: row.channelId },
          });
          if (!channel || channel.status !== "CONNECTED") {
            throw new Error("Channel tidak terhubung.");
          }
          const provider = getProvider(channel);
          const replyTo = row.replyToWaMessageId
            ? {
                waMessageId: row.replyToWaMessageId,
                fromMe: row.replyToFromMe ?? false,
                body: row.replyToBody ?? "",
              }
            : undefined;
          let result: { waMessageId?: string };
          if (row.mediaId) {
            // Media send (PRD 24): `body` is the caption when present. The
            // asset's mime decides the WhatsApp message type - image/* goes as
            // an image, anything else as a document (filename required).
            const asset = await prisma.mediaAsset.findUnique({
              where: { id: row.mediaId },
              select: { data: true, mimeType: true },
            });
            if (!asset) throw new Error("Media asset not found.");
            result = asset.mimeType.startsWith("image/")
              ? await provider.sendImage({
                  to: row.toJid,
                  link: publicMediaUrl(row.mediaId),
                  bytes: Buffer.from(asset.data),
                  mimeType: asset.mimeType,
                  ...(row.body && row.body.length > 0 ? { caption: row.body } : {}),
                  ...(replyTo ? { replyTo } : {}),
                })
              : await provider.sendDocument({
                  to: row.toJid,
                  link: publicMediaUrl(row.mediaId),
                  bytes: Buffer.from(asset.data),
                  mimeType: asset.mimeType,
                  filename: row.filename ?? "document",
                  ...(row.body && row.body.length > 0 ? { caption: row.body } : {}),
                  ...(replyTo ? { replyTo } : {}),
                });
          } else if (row.templateName) {
            result = await provider.sendTemplate({
              to: row.toJid,
              templateName: row.templateName,
              languageCode: row.language ?? "id",
            });
          } else {
            result = await provider.sendText({
              to: row.toJid,
              body: row.body ?? "",
              ...(replyTo ? { replyTo } : {}),
            });
          }
          await prisma.outboundMessage.update({
            where: { id: row.id },
            data: {
              status: "SENT",
              waMessageId: result.waMessageId ?? null,
              sentAt: new Date(),
              error: null,
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Gagal mengirim.";
          await prisma.outboundMessage
            .update({
              where: { id: row.id },
              data: { status: "FAILED", error: message.slice(0, 500) },
            })
            .catch(() => undefined);
        }
      });
    }
  });
}

import prisma from "@attcos/core/lib/db";
import type { ChannelCommandKind } from "@prisma/client";
import {
  channelCommandRequestSchema,
  channelCommandResultSchema,
} from "@attcos/core/types/channel-queue";

// Channel command queue (PRD 23C Phase 6). Connect/QR/disconnect used to be
// in-process calls into the Baileys socket map; the socket now lives in the
// worker, so the dashboard routes enqueue a ChannelCommand and the worker
// executes it (services/channel-runtime.ts). The command row doubles as the
// QR transport: while a CONNECT is pending, the worker streams Baileys'
// rotating QR into `result` so the dashboard's qr route can poll it.
// PRD 34: a CODE pairing request (method + phone number) rides into the same
// `result` column at creation - there is no payload column, and the worker
// reads it once then preserves the fields while writing progress.

export async function createChannelCommand(input: {
  tenantId: string;
  channelId: string;
  kind: ChannelCommandKind;
  requestedBy: string;
  request?: { method?: "QR" | "CODE"; pairingNumber?: string };
}): Promise<string> {
  const request = channelCommandRequestSchema.safeParse(input.request ?? {});
  const row = await prisma.channelCommand.create({
    data: {
      tenantId: input.tenantId,
      channelId: input.channelId,
      kind: input.kind,
      requestedBy: input.requestedBy,
      ...(request.success && (request.data.method || request.data.pairingNumber)
        ? { result: request.data }
        : {}),
    },
    select: { id: true },
  });
  return row.id;
}

// Bounded poll until the command reaches a terminal status. Returns the
// parsed result (qr/code/open/closeCode) plus error text - both null-ish
// when the command is still pending at timeout (worker down).
export async function awaitChannelCommand(
  id: string,
  timeoutMs: number
): Promise<{
  done: boolean;
  failed: boolean;
  qr: string | null;
  code: string | null;
  open: boolean;
  closeCode: number | null;
  error: string | null;
}> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await prisma.channelCommand.findUnique({
      where: { id },
      select: { status: true, result: true, error: true },
    });
    if (row && (row.status === "DONE" || row.status === "FAILED")) {
      const parsed = channelCommandResultSchema.safeParse(row.result ?? {});
      const result = parsed.success ? parsed.data : {};
      return {
        done: row.status === "DONE",
        failed: row.status === "FAILED",
        qr: result.qr ?? null,
        code: result.code ?? null,
        open: result.open ?? false,
        closeCode: result.closeCode ?? null,
        error: row.error,
      };
    }
    if (Date.now() >= deadline) {
      return {
        done: false,
        failed: false,
        qr: null,
        code: null,
        open: false,
        closeCode: null,
        error: "Worker tidak merespons.",
      };
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

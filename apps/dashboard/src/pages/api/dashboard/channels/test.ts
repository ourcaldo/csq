import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession } from "@attcos/core/lib/auth";
import { canManageChannel } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import { enqueueOutbound, awaitOutbound } from "@attcos/core/lib/outbox";
import { requireTenant, respondError, strQuery } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// Test a channel by sending a small text to a given number via the channel's
// provider. OWNER-only, tenant-scoped (plan 7.5). Useful to confirm Cloud API
// creds or a Baileys session works end-to-end.
const testSchema = z.object({
  to: z.string().min(5).max(32),
});

export type TestResult = { ok: boolean; waMessageId?: string };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<TestResult>>
) {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const id = strQuery(req.query, "id");
    if (!id) return respondError(res, "VALIDATION_ERROR", "ID channel tidak valid.");

    const parsed = testSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", parsed.error.message);
    }

    const channel = await prisma.channel.findFirst({ where: { id, tenantId } });
    if (!channel) return respondError(res, "NOT_FOUND", "Channel tidak ditemukan.");
    // PRD 29 section 6.1: a test send is a per-channel KELOLA power.
    if (!(await canManageChannel(session, channel.id))) {
      return respondError(res, "PERMISSION_DENIED", "Tidak punya akses kelola saluran ini.");
    }
    if (channel.status !== "CONNECTED") {
      return respondError(res, "VALIDATION_ERROR", "Channel belum terhubung.");
    }

    try {
      // Phase 6: the send flows through the worker's outbox (the dashboard
      // holds no socket); the bounded await keeps the old synchronous UX.
      const outboxId = await enqueueOutbound({
        tenantId,
        channelId: channel.id,
        to: parsed.data.to,
        body: "Test dari ATTCos dashboard ✅ - channel aktif.",
        source: "TEST",
      });
      const result = await awaitOutbound(outboxId);
      if (result.status !== "SENT") {
        return respondError(res, "INTERNAL_ERROR", result.error ?? "Gagal mengirim test.");
      }
      return res
        .status(200)
        .json(apiOk({ ok: true, waMessageId: result.waMessageId ?? undefined }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Gagal mengirim test.";
      return respondError(res, "INTERNAL_ERROR", message);
    }
  });
}

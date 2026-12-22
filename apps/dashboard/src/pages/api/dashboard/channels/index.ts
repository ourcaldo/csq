import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { listChannelsForSession } from "@/lib/channels-server";
import type { ChannelView } from "@/components/dashboard/channels/types";

// List the tenant's WhatsApp channels (plan 7.5). Read-only; any authenticated
// tenant user may view. The `config` Json blob holds provider secrets (Cloud API
// token/appSecret), so the shared query sanitizes with the existing Zod schemas
// before returning - only non-secret fields (phoneNumberId for Cloud API,
// tosAcknowledged for Baileys) are exposed to the client.

export default async function handler(
  _req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ items: ChannelView[] }>>
) {
  if (_req.method !== "GET") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(_req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  // Audit run-4 (ungated-list-read): the catalog's read key gates this
  // route - a role without saluran.lihat must not read this data.
  if (!requirePermission(session, "saluran.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses.");
  }

  // Archived channels are hidden from the working list (PRD 15); data
  // stays queryable everywhere else. ?includeArchived=1 returns them too
  // (the Diarsipkan tab) - with their archivedAt timestamp for the UI.
  const includeArchived = _req.query.includeArchived === "1";
  const items = await listChannelsForSession(session, includeArchived);
  return res.status(200).json(apiOk({ items }));
}

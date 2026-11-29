import { randomBytes } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@csq/core/lib/auth";
import { requireTenant, respondError } from "@csq/core/lib/queries";
import { withTenantContext } from "@csq/core/lib/tenant-context";
import { getAuthUrl } from "@csq/core/services/sheets";

// Step 1 of the Google Sheets OAuth flow: redirect the (authenticated) owner
// to Google's consent screen. Audit 2026-11-29 M15: state is a random
// one-time nonce stored in an httpOnly cookie, NOT the tenantId (guessable).
// The callback compares ?state against the cookie and clears it.
const STATE_COOKIE = "sheets_oauth_state";
const STATE_TTL_SECONDS = 600;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  // SEC-2 (PRD 16): business-data imports and Google connections are
  // OWNER-only (PRD 18.1).
  if (!requirePermission(session, "impor.kelola")) {
    return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat mengubah data bisnis.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (req.method !== "GET") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    const nonce = randomBytes(32).toString("hex");
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader(
      "Set-Cookie",
      `${STATE_COOKIE}=${nonce}; HttpOnly; Path=/api/import/sheets; Max-Age=${STATE_TTL_SECONDS}; SameSite=Lax${secure}`
    );
    const url = getAuthUrl(nonce);
    res.redirect(url);
  });
}

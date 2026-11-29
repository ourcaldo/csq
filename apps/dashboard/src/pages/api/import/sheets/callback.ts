import { timingSafeEqual } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@csq/core/lib/db";
import { getAuthSession, requirePermission } from "@csq/core/lib/auth";
import { requireTenant } from "@csq/core/lib/queries";
import { withTenantContext } from "@csq/core/lib/tenant-context";
import { apiError } from "@csq/core/types/api";
import { handleOAuthCallback } from "@csq/core/services/sheets";
import { setGoogleCreds } from "@csq/core/lib/google-connect";

// Step 2: Google redirects here with ?code=...&state=... Exchange the code
// for tokens and store them ON THE TENANT. Audit 2026-11-29 M15: state must
// equal the one-time nonce cookie the auth step set (constant-time compare,
// cleared here) - the old state=tenantId scheme was guessable, letting an
// attacker who learns a tenant id trick a logged-in owner into binding the
// attacker's Google account to the victim tenant. The tenant itself stays
// session-derived (authoritative). We also find-or-create the placeholder
// GOOGLE_SHEETS DataSource (was a create-per-hit) so refreshes cannot
// duplicate rows.
const STATE_COOKIE = "sheets_oauth_state";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Metode tidak didukung." } });
    return;
  }

  const session = await getAuthSession(req, res);
  if (!session) {
    res.redirect("/login?error=sheets_auth");
    return;
  }
  // SEC-2 (PRD 16): business-data imports and Google connections are
  // OWNER-only (PRD 18.1).
  if (!requirePermission(session, "impor.kelola")) {
    return res.status(403).json(apiError("PERMISSION_DENIED", "Hanya owner yang dapat mengubah data bisnis."));
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    if (!code) {
      res.redirect("/dashboard/sources?error=sheets_no_code");
      return;
    }
    // One-time nonce check: the cookie the auth step set must match ?state.
    const cookieNonce =
      /(?:^|;\s*)sheets_oauth_state=([a-f0-9]{64})\b/.exec(req.headers.cookie ?? "")?.[1] ?? "";
    const validState =
      cookieNonce !== "" &&
      state.length === cookieNonce.length &&
      timingSafeEqual(Buffer.from(state), Buffer.from(cookieNonce));
    // Clear the nonce regardless of the outcome (one-time use).
    res.setHeader(
      "Set-Cookie",
      `${STATE_COOKIE}=; HttpOnly; Path=/api/import/sheets; Max-Age=0; SameSite=Lax`
    );
    if (!validState) {
      res.redirect("/dashboard/sources?error=sheets_state");
      return;
    }

    try {
      const creds = await handleOAuthCallback(code);
      // Persist the connection at the tenant level (no tokens in DataSource.config).
      await setGoogleCreds(tenantId, creds);
      // Idempotent placeholder: reuse the tenant's existing unbound
      // GOOGLE_SHEETS source instead of creating one per callback hit.
      const source =
        (await prisma.dataSource.findFirst({
          where: { tenantId, type: "GOOGLE_SHEETS" },
          orderBy: { createdAt: "asc" },
        })) ??
        (await prisma.dataSource.create({
          data: {
            tenantId,
            type: "GOOGLE_SHEETS",
            name: "Google Sheets",
            config: {
              spreadsheetId: "",
              sheetName: "",
              mapping: { name: null, price: null, quantity: null },
            },
            status: "INACTIVE",
          },
        }));
      res.redirect(`/dashboard/sources?google=connected&sheets_source=${source.id}`);
    } catch {
      res.redirect("/dashboard/sources?error=sheets_callback");
    }
  });
}

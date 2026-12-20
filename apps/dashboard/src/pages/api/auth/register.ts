import { randomUUID } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@attcos/core/lib/db";
import { createTenantWithOwner } from "@attcos/core/lib/provision-tenant";
import { withSystemContext } from "@attcos/core/lib/tenant-context";
import { registerSchema } from "@attcos/core/types/auth";
import { apiError, apiOk, type ApiResponse } from "@attcos/core/types/api";
import { checkRateLimit } from "@attcos/core/lib/rate-limit";
import { isLocked, recordFailure, reset } from "@attcos/core/lib/login-throttle";
import { clientIp } from "@attcos/core/lib/client-ip";

function slugify(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Registration creates a Tenant + its OWNER User in one transactional nested
// write (PRD FR-AU-005). Slug is suffixed to avoid collisions on the @unique.
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ tenantId: string }>>
) {
  // No session yet: registration creates a cross-tenant Tenant + OWNER user,
  // so it runs in the bypass context (PRD 16 SEC-1).
  return withSystemContext(async () => {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json(apiError("INTERNAL_ERROR", "Method not allowed"));
    }

    // Audit 2026-11-29 M3: public registration is rate-limited per IP so a
    // script cannot mass-create tenants (DB bloat, slug squatting).
    if (!checkRateLimit(`dash-register:${clientIp(req)}`, 5, 60 * 60_000)) {
      return res
        .status(429)
        .json(apiError("RATE_LIMITED", "Terlalu banyak percobaan pendaftaran. Coba lagi nanti."));
    }

    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json(apiError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid input"));
    }

    const { businessName, name, email, password } = parsed.data;
    const lowerEmail = email.toLowerCase();

    // Audit 2026-11-29 M3: same shared helper, keyed by email, stops a
    // signup flood aimed at one address.
    const accountKey = `dash-register-email:${lowerEmail}`;
    if (isLocked(accountKey)) {
      return res
        .status(429)
        .json(apiError("RATE_LIMITED", "Terlalu banyak percobaan pendaftaran. Coba lagi nanti."));
    }

    const existing = await prisma.user.findUnique({ where: { email: lowerEmail } });
    if (existing) {
      recordFailure(accountKey);
      return res.status(409).json(apiError("VALIDATION_ERROR", "Email sudah terdaftar"));
    }

    const slug = `${slugify(businessName)}-${randomUUID().slice(0, 4)}`;

    const { tenantId } = await createTenantWithOwner({
      name: businessName,
      slug,
      ownerEmail: lowerEmail,
      ownerName: name,
      ownerPassword: password,
      // Self-signup: the user picked this password themselves - no forced
      // rotation banner on first login.
      requirePasswordChange: false,
    });

    reset(accountKey);
    return res.status(201).json(apiOk({ tenantId }));
  });
}

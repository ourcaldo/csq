import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@attcos/core/lib/db";
import { withSystemContext } from "@attcos/core/lib/tenant-context";
import { assignRequestId } from "@attcos/core/lib/request-id";
import { checkRateLimit } from "@attcos/core/lib/rate-limit";
import { clientIp } from "@attcos/core/lib/client-ip";
import { isLocked, recordFailure, reset } from "@attcos/core/lib/login-throttle";
import { signAccessToken, ACCESS_TOKEN_TTL_SECONDS } from "@attcos/core/lib/api-jwt";
import {
  generateRefreshToken,
  hashRefreshToken,
  REFRESH_TOKEN_TTL_MS,
} from "@attcos/core/lib/refresh-tokens";
import { apiError, apiOk, type ApiResponse } from "@attcos/core/types/api";
import { refreshTokenRequestSchema, type TokenPair } from "@attcos/core/lib/api-contract";

// POST /api/v1/auth/refresh - rotate a refresh token for a fresh pair
// (PRD 23C Phase 8). The presented token is ALWAYS revoked - replaying a
// used refresh token yields 401 (rotation detects theft of the cookie jar).

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<TokenPair>>
) {
  assignRequestId(req, res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json(apiError("METHOD_NOT_ALLOWED", "Method not allowed"));
  }
  const ip = clientIp(req);
  if (!checkRateLimit(`refresh:${ip}`, 20, 60_000)) {
    return res.status(429).json(apiError("RATE_LIMITED", "Terlalu banyak percobaan."));
  }

  const parsed = refreshTokenRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(apiError("VALIDATION_ERROR", "Payload tidak valid."));
  }

  // Token-hash lookups cross tenants: bypass context (PRD 16 SEC-1).
  return withSystemContext(async () => {
    const row = await prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(parsed.data.refreshToken) },
    });
    // M2: per-user lockout on top of the per-IP limit. Keyed by the token
    // owner when the hash resolves; an unknown hash has no account to key.
    if (row && isLocked(`api-refresh:${row.userId}`)) {
      return res
        .status(429)
        .json(apiError("RATE_LIMITED", "Terlalu banyak percobaan. Coba lagi dalam 15 menit."));
    }
    if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) {
      if (row) recordFailure(`api-refresh:${row.userId}`);
      return res.status(401).json(apiError("UNAUTHORIZED", "Refresh token tidak valid."));
    }
    const user = await prisma.user.findUnique({ where: { id: row.userId } });
    if (!user || !user.tenantId) {
      return res.status(401).json(apiError("UNAUTHORIZED", "Refresh token tidak valid."));
    }
    // Audit run-4 (api-token-must-rotate): the forced-rotation flag kills
    // refresh flows too - a flagged credential must not keep minting
    // access tokens.
    if (user.mustChangePassword) {
      return res.status(403).json(
        apiError("MUST_CHANGE_PASSWORD", "Password harus diganti terlebih dahulu melalui dashboard.")
      );
    }
    // SEC-4 (PRD 16): a suspended tenant is locked out with a distinct code.
    const tenant = await prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { status: true },
    });
    if (tenant?.status === "SUSPENDED") {
      return res
        .status(403)
        .json(apiError("TENANT_SUSPENDED", "Tenant dinonaktifkan. Hubungi operator."));
    }

    // Rotate: the presented token dies, a new one is born in the same action.
    // Conditional revocation IS the gate (audit run-1,
    // apiv1.auth.refresh-rotation-race): an unconditional update let two
    // concurrent presentations both mint successors, defeating theft
    // detection. count === 0 means another request already rotated it.
    const revoked = await prisma.refreshToken.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (revoked.count === 0) {
      return res.status(401).json(apiError("UNAUTHORIZED", "Refresh token tidak valid."));
    }
    const refresh = generateRefreshToken();
    await prisma.refreshToken.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        tokenHash: refresh.hash,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      },
    });

    const accessToken = await signAccessToken({
      userId: user.id,
      tenantId: user.tenantId,
      role: user.isOwner ? "OWNER" : "STAFF",
      passwordChangedAt: user.passwordChangedAt?.toISOString() ?? null,
    });
    reset(`api-refresh:${user.id}`);
    return res.status(200).json(
      apiOk({
        accessToken,
        refreshToken: refresh.token,
        tokenType: "Bearer",
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      })
    );
  });
}

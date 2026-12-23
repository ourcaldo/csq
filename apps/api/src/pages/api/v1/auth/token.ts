import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@attcos/core/lib/db";
import { withSystemContext } from "@attcos/core/lib/tenant-context";
import { hashPassword, verifyPassword } from "@attcos/core/lib/password";
import { assignRequestId } from "@attcos/core/lib/request-id";
import { checkRateLimit } from "@attcos/core/lib/rate-limit";
import { clientIp } from "@attcos/core/lib/client-ip";
import { isLocked, recordFailure, reset } from "@attcos/core/lib/login-throttle";
import { signAccessToken, ACCESS_TOKEN_TTL_SECONDS } from "@attcos/core/lib/api-jwt";
import {
  generateRefreshToken,
  REFRESH_TOKEN_TTL_MS,
} from "@attcos/core/lib/refresh-tokens";
import { apiError, apiOk, type ApiResponse } from "@attcos/core/types/api";
import { logAction } from "@attcos/core/lib/audit";
import { authTokenRequestSchema, type TokenPair } from "@attcos/core/lib/api-contract";

// POST /api/v1/auth/token - the mobile realm's credential exchange (PRD
// 23C Phase 8): email + password -> short-lived access JWT + opaque refresh
// token. Hard rate limit per IP (brute-force guard). Timing-equalized: an
// unknown email still pays the bcrypt cost before being rejected.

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
  if (!checkRateLimit(`auth:${ip}`, 5, 60_000)) {
    return res.status(429).json(apiError("RATE_LIMITED", "Terlalu banyak percobaan. Coba lagi sebentar."));
  }

  const parsed = authTokenRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(apiError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Payload tidak valid."));
  }

  // The email lookup happens before the tenant is known: bypass context
  // (PRD 16 SEC-1).
  return withSystemContext(async () => {
    // M2: per-account lockout on top of the per-IP limit - a distributed
    // stuffing run against one email cannot rotate IPs around this.
    const accountKey = `api-token:${parsed.data.email}`;
    if (isLocked(accountKey)) {
      return res
        .status(429)
        .json(apiError("RATE_LIMITED", "Akun terkunci sementara. Coba lagi dalam 15 menit."));
    }
    const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
    // Unknown email still burns a bcrypt round - the response time must not
    // reveal whether the account exists.
    const passwordOk = await verifyPassword(
      parsed.data.password,
      user?.passwordHash ?? (await hashPassword(parsed.data.password))
    );
    if (!user || !passwordOk) {
      recordFailure(accountKey);
      return res.status(401).json(apiError("UNAUTHORIZED", "Email atau password salah."));
    }
    reset(accountKey);
    if (!user.tenantId) {
      return res.status(403).json(apiError("PERMISSION_DENIED", "Akun tidak terhubung ke tenant."));
    }
    // Audit run-4 (api-token-must-rotate): the bootstrap credential is
    // single-use by policy (run-3 forced rotation) - it must not outlive
    // first login by minting an API token instead.
    if (user.mustChangePassword) {
      return res.status(403).json(
        apiError("MUST_CHANGE_PASSWORD", "Password harus diganti terlebih dahulu melalui dashboard.")
      );
    }
    // SEC-4 (PRD 16): a suspended tenant is locked out of the token realm
    // with a distinct code.
    const tenant = await prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { status: true },
    });
    if (tenant?.status === "SUSPENDED") {
      return res
        .status(403)
        .json(apiError("TENANT_SUSPENDED", "Tenant dinonaktifkan. Hubungi operator."));
    }

    const accessToken = await signAccessToken({
      userId: user.id,
      tenantId: user.tenantId,
      role: user.isOwner ? "OWNER" : "STAFF",
      passwordChangedAt: user.passwordChangedAt?.toISOString() ?? null,
    });
    const refresh = generateRefreshToken();
    await prisma.refreshToken.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        tokenHash: refresh.hash,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      },
    });
    await logAction({
      tenantId: user.tenantId,
      agentId: null,
      action: "user.api_token_issued",
      entityType: "User",
      entityId: user.id,
      approvalStatus: "NONE",
      customerPhone: undefined,
      afterValue: { email: user.email },
    });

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

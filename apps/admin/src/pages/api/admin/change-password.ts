import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@attcos/core/lib/db";
import { apiError, apiOk, type ApiResponse } from "@attcos/core/types/api";
import { requireAdmin, auditAdminAction } from "@/lib/admin-auth";
import { hashPassword, verifyPassword } from "@attcos/core/lib/password";
import { z } from "zod";
import { withSystemContext } from "@attcos/core/lib/tenant-context";

// Operator self-service password change (audit 2026-11-29 M25). The current
// password is verified first and passwordChangedAt is bumped so older admin
// JWTs fail the per-request revocation check.

const changeSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(200),
});

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<unknown>>
) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  if (req.method !== "POST") {
    return res.status(405).json(apiError("METHOD_NOT_ALLOWED", "Method not allowed"));
  }
  const parsed = changeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json(apiError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload."));
  }
  return withSystemContext(async () => {
    const row = await prisma.adminUser.findUnique({
      where: { id: admin.adminId },
      select: { id: true, passwordHash: true },
    });
    if (!row) {
      return res.status(401).json(apiError("UNAUTHORIZED", "Admin login required."));
    }
    const ok = await verifyPassword(parsed.data.currentPassword, row.passwordHash);
    if (!ok) {
      return res.status(400).json(apiError("VALIDATION_ERROR", "Current password is incorrect."));
    }
    if (parsed.data.newPassword === parsed.data.currentPassword) {
      return res
        .status(400)
        .json(apiError("VALIDATION_ERROR", "New password must differ from the current password."));
    }
    await prisma.adminUser.update({
      where: { id: row.id },
      data: {
        passwordHash: await hashPassword(parsed.data.newPassword),
        passwordChangedAt: new Date(),
      },
    });
    await auditAdminAction({
      adminId: admin.adminId,
      email: admin.email,
      action: "admin.change_password",
      targetType: "AdminUser",
      targetId: row.id,
    });
    return res.status(200).json(apiOk({ changed: true }));
  });
}

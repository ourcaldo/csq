import { createHash } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import prisma from "@attcos/core/lib/db";
import { hashPassword } from "@attcos/core/lib/password";
import { logHuman } from "@attcos/core/lib/audit";
import { withSystemContext, withSystemTransaction } from "@attcos/core/lib/tenant-context";
import { HttpError, respondError, strQuery } from "@attcos/core/lib/queries";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// FEA-5 (PRD 16): public consumer of the one-time invite token. There is no
// session yet - the invite is looked up by token hash across tenants, so the
// whole handler runs in the system (bypass) context, exactly like register.
// GET resolves the token for the set-password page; POST creates the User
// (password is the invitee's own choice, so mustChangePassword stays false)
// and burns the token by setting acceptedAt.

const acceptSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8, "Password minimal 8 karakter"),
  name: z.string().min(1).max(120).optional(),
});

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ email: string } | { userId: string }>>
) {
  return withSystemContext(async () => {
    if (req.method === "GET") {
      const token = strQuery(req.query, "token");
      if (!token) {
        return respondError(res, "VALIDATION_ERROR", "Tautan undangan tidak valid - token tidak ditemukan di URL.");
      }
      const invite = await prisma.teamInvite.findUnique({
        where: { tokenHash: hashToken(token) },
      });
      if (!invite) {
        return respondError(res, "NOT_FOUND", "Undangan tidak ditemukan - mungkin sudah dibatalkan atau tautannya tidak lengkap. Minta owner mengirim ulang undangan.");
      }
      if (invite.acceptedAt) {
        return respondError(res, "VALIDATION_ERROR", "Undangan ini sudah pernah dipakai. Masuk dengan email dan password Anda, atau minta owner undangan baru.");
      }
      if (invite.expiresAt <= new Date()) {
        return respondError(res, "VALIDATION_ERROR", "Undangan sudah kedaluwarsa (berlaku 7 hari). Minta owner mengirim ulang dari halaman Tim.");
      }
      return res.status(200).json(apiOk({ email: invite.email }));
    }

    if (req.method !== "POST") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    const parsed = acceptSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? "Input tidak valid."
      );
    }

    const invite = await prisma.teamInvite.findUnique({
      where: { tokenHash: hashToken(parsed.data.token) },
    });
    if (!invite) {
      return respondError(res, "NOT_FOUND", "Undangan tidak ditemukan - mungkin sudah dibatalkan atau tautannya tidak lengkap. Minta owner mengirim ulang undangan.");
    }
    if (invite.acceptedAt) {
      return respondError(res, "VALIDATION_ERROR", "Undangan ini sudah pernah dipakai. Masuk dengan email dan password Anda, atau minta owner undangan baru.");
    }
    if (invite.expiresAt <= new Date()) {
      return respondError(res, "VALIDATION_ERROR", "Undangan sudah kedaluwarsa (berlaku 7 hari). Minta owner mengirim ulang dari halaman Tim.");
    }

    const existing = await prisma.user.findUnique({ where: { email: invite.email } });
    if (existing) {
      return respondError(res, "VALIDATION_ERROR", "Email sudah terdaftar - masuk saja.");
    }

    // Audit 2026-11-29 M19: atomic accept. The invite burn, the seat re-check
    // (under the tenant advisory lock for limited plans, audit run-2), and
    // the user create run in ONE transaction: burn-first via updateMany so
    // two simultaneous accepts of one token cannot both pass, and a crash
    // after the burn can never leave the token reusable. A seat-full or
    // duplicate-email failure rolls the burn back, so the invite stays
    // burnable (audit run-1 behavior kept).
    const entitlements = await getTenantEntitlements(invite.tenantId);
    const staffLimit = entitlements.staffLimit;

    let user: { id: string; roleId: string | null };
    try {
      user = await withSystemTransaction(async (tx) => {
        const burned = await tx.teamInvite.updateMany({
          where: { id: invite.id, acceptedAt: null },
          data: { acceptedAt: new Date() },
        });
        if (burned.count === 0) {
          throw new HttpError(
            "VALIDATION_ERROR",
            "Undangan ini sudah pernah dipakai. Masuk dengan email dan password Anda, atau minta owner undangan baru."
          );
        }
        if (staffLimit !== null) {
          const tenantLockKey = (BigInt(
            // Stable 63-bit key from the tenant UUID (fnv-ish fold of both halves).
            BigInt(`0x${invite.tenantId.replace(/-/g, "").slice(0, 16)}`)
          ) &
            BigInt("0x7fffffffffffffff")) as bigint;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${tenantLockKey})`;
          const staff = await tx.user.count({
            where: { tenantId: invite.tenantId, isOwner: false },
          });
          if (staff >= staffLimit) {
            throw new HttpError(
              "PERMISSION_DENIED",
              `Kuota staf paket sudah penuh (${staffLimit}). Hubungi owner.`
            );
          }
        }
        return tx.user.create({
          data: {
            email: invite.email,
            name: parsed.data.name ?? null,
            passwordHash: await hashPassword(parsed.data.password),
            roleId: invite.roleId,
            tenantId: invite.tenantId,
            // Audit run-3: stamp the self-chosen password so any forged
            // pre-accept session material cannot exist.
            passwordChangedAt: new Date(),
          },
        });
      });
    } catch (err) {
      if (err instanceof HttpError) {
        return respondError(res, err.code, err.message);
      }
      // Concurrent accept of the same invite's email: friendly, not a 500.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        return respondError(res, "VALIDATION_ERROR", "Email sudah terdaftar - masuk saja.");
      }
      return respondError(res, "INTERNAL_ERROR", "Gagal menerima undangan.");
    }
    await logHuman({
      tenantId: invite.tenantId,
      action: "user.invite_accepted",
      entityType: "User",
      entityId: user.id,
      beforeValue: { inviteId: invite.id, email: invite.email, acceptedAt: null },
      afterValue: { inviteId: invite.id, userId: user.id, roleId: user.roleId },
    });
    return res.status(201).json(apiOk({ userId: user.id }));
  });
}

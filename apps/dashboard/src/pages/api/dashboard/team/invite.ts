import { createHash, randomBytes } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import prisma from "@attcos/core/lib/db";
import { logHuman } from "@attcos/core/lib/audit";
import { withTenantContext, withSystemTransaction } from "@attcos/core/lib/tenant-context";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { resolveEmailProvider } from "@attcos/core/lib/email-config";
import { sendEmailWithProvider } from "@attcos/core/services/email";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// FEA-5 (PRD 16): the owner invites a staff member by email. No account and
// no password exist after this call - only a one-time TeamInvite whose raw
// token (random 32 bytes) is never stored, just its sha256 hash, with a
// 7-day expiry. The invitee sets their own password on /accept-invite. When
// the tenant has no email provider configured, or the send fails, the invite
// link is returned ONCE so the owner can relay it out-of-band.

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const inviteSchema = z.object({
  email: z.string().email().min(1),
  name: z.string().min(1).max(120),
  // PRD 29: the role the invitee will hold (must belong to this tenant).
  roleId: z.string().uuid().min(1),
});

const inviteResultSchema = z.object({
  inviteId: z.string(),
  email: z.string(),
  roleId: z.string(),
  emailed: z.boolean(),
  inviteLink: z.string().optional(),
  note: z.string().optional(),
});
export type InviteResult = z.infer<typeof inviteResultSchema>;

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<InviteResult>>
) {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "pengaturan.tim")) {
    return respondError(
      res,
      "PERMISSION_DENIED",
      "Hanya owner yang dapat mengundang staff."
    );
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const parsed = inviteSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? "Input tidak valid."
      );
    }

    const email = parsed.data.email.toLowerCase();

    // PRD 29: the invite carries a role from this tenant's catalog.
    const role = await prisma.role.findFirst({
      where: { id: parsed.data.roleId, tenantId },
      select: { id: true },
    });
    if (!role) {
      return respondError(res, "VALIDATION_ERROR", "Peran tidak ditemukan.");
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return respondError(res, "VALIDATION_ERROR", "Email sudah terdaftar.");
    }

    // FEA-5 amendment (owner report 2026-11-26): re-inviting the same email
    // must leave exactly ONE live link. Cancel deletes rows, so every earlier
    // invite email kept a link that failed with "tidak valid atau sudah
    // dibatalkan" while the newest one worked - the invitee cannot tell which
    // email to open. Supersede the older pending invites here.
    const superseded = await prisma.teamInvite.findMany({
      where: { tenantId, email, acceptedAt: null },
      select: { id: true },
    });
    if (superseded.length > 0) {
      await prisma.teamInvite.deleteMany({
        where: { id: { in: superseded.map((s) => s.id) } },
      });
      await logHuman({
        actorEmail: session.user.email ?? undefined,
        tenantId,
        action: "team.invite_superseded",
        entityType: "TeamInvite",
        entityId: superseded[0].id,
        beforeValue: { email, inviteIds: superseded.map((s) => s.id) },
      });
    }

    const token = randomBytes(32).toString("hex");

    // Plan staff seats (PRD 13). Owner is not a seat; only STAFF users count.
    // Pending unexpired invites count too (audit run-1,
    // invite-accept-staff-limit-bypass): counting only accepted users let an
    // owner stockpile unlimited invites while under the limit, and accept
    // never re-checked - the seat is consumed at accept time.
    // Audit run-2 (invite-accept-stafflimit-toctou): count+create wrapped in
    // one transaction with the tenant advisory lock so concurrent invites
    // cannot each pass on the same stale count (stockpile window).
    const entitlements = await getTenantEntitlements(tenantId);
    let invite: { id: string; expiresAt: Date };
    if (entitlements.staffLimit !== null) {
      const staffLimit = entitlements.staffLimit;
      const tenantLockKey = (BigInt(
        BigInt(`0x${tenantId.replace(/-/g, "").slice(0, 16)}`)
      ) &
        BigInt("0x7fffffffffffffff")) as bigint;
      const inviteRow = await withSystemTransaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${tenantLockKey})`;
        const [staff, pending] = await Promise.all([
          tx.user.count({ where: { tenantId, isOwner: false } }),
          tx.teamInvite.count({
            where: { tenantId, acceptedAt: null, expiresAt: { gt: new Date() } },
          }),
        ]);
        if (staff + pending >= staffLimit) {
          return null;
        }
        return tx.teamInvite.create({
          data: {
            tenantId,
            email,
            roleId: parsed.data.roleId,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + INVITE_TTL_MS),
            invitedById: session.user.id,
          },
        });
      });
      if (!inviteRow) {
        return respondError(
          res,
          "PERMISSION_DENIED",
          `Paket ${entitlements.planName ?? "tenant"} hanya mendukung ${entitlements.staffLimit} staf.`
        );
      }
      invite = inviteRow;
    } else {
      invite = await prisma.teamInvite.create({
        data: {
          tenantId,
          email,
          roleId: parsed.data.roleId,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
          invitedById: session.user.id,
        },
      });
    }

    const inviteLink = `${process.env.NEXTAUTH_URL ?? ""}/accept-invite?token=${token}`;

    // Tenant's own provider first; platform SMTP (admin console) is the
    // fallback (owner request 2026-11-10).
    const provider = await resolveEmailProvider(tenantId);
    let emailed = false;
    if (provider) {
      try {
        await sendEmailWithProvider(provider, {
          to: email,
          subject: "Undangan tim ATTCos",
          text:
            `Halo ${parsed.data.name},\n\n` +
            "Anda diundang bergabung ke tim ATTCos. Buka tautan berikut untuk membuat password dan mengaktifkan akun Anda:\n\n" +
            `${inviteLink}\n\n` +
            "Tautan berlaku 7 hari dan hanya dapat dipakai sekali. Jika Anda tidak merasa diundang, abaikan email ini.",
        });
        emailed = true;
      } catch (err) {
        // PRD 28 Part F: log the real reason. Silent email failures made the
        // owner think invites "failed" while the rows existed.
        console.error("[team/invite] email send failed:", err);
        emailed = false;
      }
    }

    await logHuman({
        actorEmail: session.user.email ?? undefined,
      tenantId,
      action: "user.invited",
      entityType: "TeamInvite",
      entityId: invite.id,
      afterValue: { email, roleId: parsed.data.roleId, emailed, expiresAt: invite.expiresAt.toISOString() },
    });

    const result = inviteResultSchema.parse(
      emailed
        ? { inviteId: invite.id, email, roleId: parsed.data.roleId, emailed }
        : {
            inviteId: invite.id,
            email,
            roleId: parsed.data.roleId,
            emailed,
            inviteLink,
            note: "Email belum dikonfigurasi - bagikan tautan ini secara manual.",
          }
    );

    return res.status(201).json(apiOk(result));
  });
}

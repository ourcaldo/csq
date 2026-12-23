import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { canRunCampaigns } from "@attcos/core/lib/campaign-access";
import { checkMediaQuota, getMediaBytesUsed } from "@attcos/core/lib/media-quota";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import { logAction } from "@attcos/core/lib/audit";

// Campaign image upload (plan 3.2.1). Raw-bytes body - the same streaming
// pattern the WhatsApp webhook uses, so no multipart parser and no new
// dependency. Caps: 5 MB per image, mime allow-list (WhatsApp image limits).
// Access: OWNER, or STAFF with the campaign permission.
//
// Owner request 2026-12-14: GET lists the media library (largest first) with
// the live quota, and DELETE removes one asset so a tenant at its
// mediaBytesLimit can reclaim space itself instead of waiting for an admin.
// Both are OWNER-only: storage is billed capacity, not a per-staff tool.

export type MediaUploadResult = { id: string; url: string };
export type MediaLibraryItem = {
  id: string;
  mimeType: string;
  byteSize: number;
  createdAt: string;
};

export const config = { api: { bodyParser: false } };

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

function readRawBody(req: NextApiRequest): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) {
        reject(new Error("IMAGE_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<unknown>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    // Media library + delete are OWNER-only (billed storage).
    if (req.method === "GET" || req.method === "DELETE") {
      if (!session.user.isOwner) {
        return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat mengelola penyimpanan media.");
      }
      if (req.method === "GET") {
        const [items, used, entitlements] = await Promise.all([
          prisma.mediaAsset.findMany({
            where: { tenantId },
            orderBy: { byteSize: "desc" },
            take: 200,
            select: { id: true, mimeType: true, byteSize: true, createdAt: true },
          }),
          getMediaBytesUsed(tenantId),
          getTenantEntitlements(tenantId),
        ]);
        return res.status(200).json(
          apiOk({
            items: items.map((a): MediaLibraryItem => ({
              id: a.id,
              mimeType: a.mimeType,
              byteSize: a.byteSize,
              createdAt: a.createdAt.toISOString(),
            })),
            used,
            limit: entitlements.mediaBytesLimit,
          })
        );
      }

      // DELETE: reclaim one asset. References are cleared in the same
      // transaction so the inbox falls back to its placeholder instead of a
      // broken image. The active logo is refused - it has its own flow under
      // Pengaturan Umum.
      const id = typeof req.query.id === "string" ? req.query.id : "";
      if (!id) {
        return respondError(res, "VALIDATION_ERROR", "ID media tidak valid.");
      }
      const asset = await prisma.mediaAsset.findFirst({
        where: { id, tenantId },
        select: { id: true, byteSize: true },
      });
      if (!asset) {
        return respondError(res, "NOT_FOUND", "Media tidak ditemukan.");
      }
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { settings: true },
      });
      const logoMediaId =
        (tenant?.settings as Record<string, unknown> | null)?.logoMediaId;
      if (logoMediaId === asset.id) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Logo aktif tidak dapat dihapus di sini. Ganti logo lewat Pengaturan Umum."
        );
      }
      await prisma.$transaction([
        prisma.message.updateMany({
          where: { tenantId, mediaId: asset.id },
          data: { mediaId: null },
        }),
        prisma.contact.updateMany({
          where: { tenantId, avatarMediaId: asset.id },
          data: { avatarMediaId: null },
        }),
        prisma.mediaAsset.delete({ where: { id: asset.id } }),
      ]);
      await logAction({
        tenantId,
        agentId: null,
        action: "media.delete",
        entityType: "MediaAsset",
        entityId: asset.id,
        approvalStatus: "NONE",
        afterValue: { byteSize: asset.byteSize },
      });
      const used = await getMediaBytesUsed(tenantId);
      const entitlements = await getTenantEntitlements(tenantId);
      return res.status(200).json(
        apiOk({ deleted: asset.id, used, limit: entitlements.mediaBytesLimit })
      );
    }

    if (!canRunCampaigns(session)) {
      return respondError(res, "PERMISSION_DENIED", "Tidak punya izin kampanye.");
    }

    if (req.method !== "POST") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    const rawMime = req.headers["content-type"];
    const mimeType = Array.isArray(rawMime) ? rawMime[0] ?? "" : rawMime ?? "";
    if (!ALLOWED_MIME.has(mimeType)) {
      return respondError(res, "VALIDATION_ERROR", "Format gambar harus JPEG, PNG, atau WebP.");
    }

    let bytes: Buffer;
    try {
      bytes = await readRawBody(req);
    } catch (err) {
      if (err instanceof Error && err.message === "IMAGE_TOO_LARGE") {
        return respondError(res, "VALIDATION_ERROR", "Gambar maksimal 5 MB.");
      }
      return respondError(res, "VALIDATION_ERROR", "Gagal membaca berkas gambar.");
    }
    if (bytes.length === 0) {
      return respondError(res, "VALIDATION_ERROR", "Berkas kosong.");
    }

    // PRD 14 amendment 2026-11-28 item 7: total media bytes per plan.
    const quota = await checkMediaQuota(tenantId, bytes.length);
    if (!quota.allowed) {
      return respondError(
        res,
        "PERMISSION_DENIED",
        "Kuota penyimpanan media paket habis. Hapus media lama atau upgrade paket."
      );
    }

    const asset = await prisma.mediaAsset.create({
      data: {
        tenantId,
        mimeType,
        byteSize: bytes.length,
        isPublic: true,
        data: bytes,
      },
    });

    // Phase 7: media serving lives in apps/api - the public URL must point at
    // its domain so Meta's fetcher can reach the image.
    const base = (process.env.API_URL ?? "").replace(/\/$/, "");
    if (!base) {
      return respondError(res, "INTERNAL_ERROR", "API_URL belum dikonfigurasi.");
    }
    const url = `${base}/api/media/${asset.id}`;
    return res.status(201).json(apiOk({ id: asset.id, url }));
  });
}

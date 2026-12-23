import type { NextApiRequest, NextApiResponse } from "next";
import { randomUUID } from "crypto";
import type { Knowledge } from "@prisma/client";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { logHuman } from "@attcos/core/lib/audit";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { knowledgeUploadSchema } from "@attcos/core/types/knowledge";
import { embedKnowledgeRow } from "@attcos/core/lib/knowledge-embed";
import { checkMediaQuota } from "@attcos/core/lib/media-quota";
import {
  extractDocumentText,
  MIME_DOCX,
  MIME_PDF,
} from "@attcos/core/services/document-extract";

// FEA-1 (PRD 16): knowledge document upload (PDF/DOCX). The file arrives as
// base64 JSON so the body parser limit is raised to fit
// a 10 MB document (~13.7 MB base64) plus JSON overhead.
export const config = { api: { bodyParser: { sizeLimit: "15mb" } } };

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

// Derive the mime from the file name extension server-side; a client-declared
// mime is never trusted for the parser choice. Unknown extensions fall through
// and the extractor rejects them.
function mimeFromFilename(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return MIME_PDF;
  if (lower.endsWith(".docx")) return MIME_DOCX;
  return "";
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<Knowledge>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (req.method !== "POST") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    if (!requirePermission(session, "pengetahuan.kelola")) {
      return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat mengunggah dokumen.");
    }

    const parsed = knowledgeUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", parsed.error.message);
    }

    const { filename, base64, title } = parsed.data;
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length === 0) {
      return respondError(res, "VALIDATION_ERROR", "Berkas kosong.");
    }
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      return respondError(res, "VALIDATION_ERROR", "Dokumen maksimal 10 MB.");
    }
    // PRD 14 amendment 2026-11-28 item 7: uploads also count against the
    // tenant's media storage quota.
    const quota = await checkMediaQuota(tenantId, bytes.length);
    if (!quota.allowed) {
      return respondError(
        res,
        "PERMISSION_DENIED",
        "Kuota penyimpanan media paket habis. Hapus media lama atau upgrade paket."
      );
    }
    const mime = mimeFromFilename(filename);
    if (!mime) {
      return respondError(res, "VALIDATION_ERROR", "Tipe dokumen tidak didukung. Gunakan PDF atau DOCX.");
    }

    let content: string;
    try {
      content = await extractDocumentText({ mime, bytes });
    } catch (err) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        err instanceof Error ? err.message : "Gagal membaca dokumen."
      );
    }

    // Uploaded documents map to POLICY: it is the closest existing
    // KnowledgeType (the demo's return/shipping policy PDFs are policies).
    const fallbackTitle = filename.replace(/\.[^.]+$/, "");
    const knowledge = await prisma.knowledge.create({
      data: {
        tenantId,
        type: "POLICY",
        title: title ?? (fallbackTitle || filename),
        content,
        // PRD 31: uploads are single-row entries; category stays null
        // ("Umum") and is editable afterwards.
        groupId: randomUUID(),
        sourceName: filename,
        mimeType: mime,
        sourceByteSize: bytes.length,
      },
    });
    await logHuman({
      tenantId,
      action: "knowledge.upload",
      entityType: "Knowledge",
      entityId: knowledge.id,
      afterValue: knowledge,
    });
    // Same best-effort embedding path as knowledge/create.ts so the extracted
    // text is retrievable via knowledge.search.
    await embedKnowledgeRow(knowledge, tenantId);
    return res.status(201).json(apiOk(knowledge));
  });
}

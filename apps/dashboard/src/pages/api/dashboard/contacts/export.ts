import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";

// Contact export (owner request 2026-11-18): CSV download of the tenant's
// contacts, including category and tag names. Any signed-in team member can
// pull it (read-only, same data the table shows).
const MAX_EXPORT_ROWS = 10_000;
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);
  // Audit run-4 (ungated-list-read): the catalog's read key gates this
  // route - a role without kontak.lihat must not read this data.
  if (!requirePermission(session, "kontak.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses.");
  }


  return withTenantContext(tenantId, async () => {
    // Audit 2026-11-29 L16: the export loaded the whole contact table into
    // memory; refuse above a sane row count with a clear message instead of
    // building an unbounded CSV.
    const total = await prisma.contact.count({ where: { tenantId } });
    if (total > MAX_EXPORT_ROWS) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        `Ekspor dibatasi ${MAX_EXPORT_ROWS} kontak (saat ini ${total}). Hapus kontak yang tidak terpakai lalu coba lagi.`
      );
    }
    const rows = await prisma.contact.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      include: {
        categories: { include: { category: true } },
        tags: { include: { tag: true } },
      },
    });

    const esc = (v: string | null) => {
      let s = v ?? "";
      // Formula-injection guard (audit run-1, contacts-export.csv-formula-
      // injection): customer-controlled fields (name via WhatsApp profile,
      // notes, email) can start with = + - @ and execute when the owner opens
      // the export in a spreadsheet app. Prefix with a single quote (OWASP
      // CSV-injection pattern) before structural quoting.
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = "nama,nomor,email,catatan,kategori,tag,dibuat";
    const lines = rows.map((c) =>
      [
        esc(c.name),
        esc(c.phone),
        esc(c.email),
        esc(c.notes),
        esc(c.categories.map((x) => x.category.name).join("; ")),
        esc(c.tags.map((x) => x.tag.name).join("; ")),
        c.createdAt.toISOString(),
      ].join(",")
    );
    const csv = [header, ...lines].join("\r\n");

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="kontak-${new Date().toISOString().slice(0, 10)}.csv"`
    );
    return res.status(200).send(csv);
  });
}

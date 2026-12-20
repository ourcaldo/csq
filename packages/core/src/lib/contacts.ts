import prisma from "@attcos/core/lib/db";
import { HttpError } from "@attcos/core/lib/queries";
import { parseFile, MAX_IMPORT_ROWS } from "@attcos/core/services/excel";
import { contactCreateSchema } from "@attcos/core/types/contact";
import type { Prisma } from "@prisma/client";
import type { z } from "zod";

// Phone normalization shared by the single add and the bulk import: strip
// non-digits, 08xx -> 628xx (same rule as createLead in inbox.ts).
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, "");
  const phone = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
  if (phone.length < 8 || phone.length > 20) {
    throw new HttpError("VALIDATION_ERROR", "Nomor WhatsApp tidak valid.");
  }
  return phone;
}

// One validated row from the import file.
export type ImportRow = z.infer<typeof contactCreateSchema> & {
  phone: string;
  categoryNames: string[];
  tagNames: string[];
};

export type ImportResult = {
  created: number;
  updated: number;
  skipped: number;
  errors: string[];
};

// Header aliases accepted for each column (case-insensitive contains).
const COLUMN_ALIASES: Record<string, string[]> = {
  phone: ["phone", "nomor", "no hp", "whatsapp", "wa", "telepon", "no wa"],
  name: ["name", "nama"],
  email: ["email"],
  notes: ["note", "notes", "catatan", "keterangan"],
  category: ["kategori", "category"],
  tags: ["tag"],
};

// Multi-value cells ("Retail; VIP" or "Retail, VIP") for tags/categories.
function splitMulti(value: unknown): string[] {
  return String(value ?? "")
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function matchColumn(headers: string[], field: string): string | null {
  const aliases = COLUMN_ALIASES[field];
  const lower = headers.map((h) => h.toLowerCase());
  for (const alias of aliases) {
    const idx = lower.findIndex((h) => h.includes(alias));
    if (idx >= 0) return headers[idx];
  }
  return null;
}

// Resolve tag/category names (case-insensitive) to ids, auto-creating any
// name that does not exist yet (owner request 2026-12-02: importing unknown
// names must create them, not fail).
async function resolveTaxonomyIds(
  tenantId: string,
  kind: "tag" | "category",
  names: string[]
): Promise<Map<string, string>> {
  // lower -> original spelling (first seen in the file), so an auto-created
  // row keeps the case the owner typed instead of being lowercased.
  const originalByLower = new Map<string, string>();
  for (const n of names) {
    const key = n.toLowerCase();
    if (!originalByLower.has(key)) originalByLower.set(key, n);
  }
  const unique = [...originalByLower.keys()];
  const map = new Map<string, string>();
  if (unique.length === 0) return map;
  const where = {
    tenantId,
    name: { in: unique, mode: "insensitive" as const },
  };
  const rows =
    kind === "tag"
      ? await prisma.tag.findMany({ where, select: { id: true, name: true } })
      : await prisma.category.findMany({ where, select: { id: true, name: true } });
  for (const r of rows) map.set(r.name.toLowerCase(), r.id);
  const missing = unique.filter((n) => !map.has(n));
  if (missing.length > 0) {
    const data = missing.map((n) => ({ tenantId, name: originalByLower.get(n) ?? n }));
    if (kind === "tag") {
      await prisma.tag.createMany({ data, skipDuplicates: true });
      const created = await prisma.tag.findMany({ where, select: { id: true, name: true } });
      for (const r of created) map.set(r.name.toLowerCase(), r.id);
    } else {
      await prisma.category.createMany({ data, skipDuplicates: true });
      const created = await prisma.category.findMany({ where, select: { id: true, name: true } });
      for (const r of created) map.set(r.name.toLowerCase(), r.id);
    }
  }
  return map;
}

// Bulk contact import (owner request 2026-11-18). Reuses parseFile (Excel/CSV,
// 10k row cap) so the transport and guard match the product import. Rows are
// validated one by one; in-file duplicates are skipped. An existing phone
// UPDATES the contact (fields present in the row; tags/categories merged) -
// owner request 2026-12-02 - and unknown tag/category names are auto-created.
export async function importContacts(
  tenantId: string,
  filename: string,
  base64: string
): Promise<ImportResult> {
  const { headers, rows } = await parseFile(Buffer.from(base64, "base64"), filename);
  const phoneCol = matchColumn(headers, "phone");
  if (!phoneCol) {
    throw new HttpError(
      "VALIDATION_ERROR",
      "Kolom nomor telepon tidak ditemukan. Gunakan header seperti phone, nomor, atau no hp."
    );
  }
  const nameCol = matchColumn(headers, "name");
  const emailCol = matchColumn(headers, "email");
  const notesCol = matchColumn(headers, "notes");
  const categoryCol = matchColumn(headers, "category");
  const tagsCol = matchColumn(headers, "tags");

  const seen = new Set<string>();
  const batch: ImportRow[] = [];
  let skipped = 0;
  const errors: string[] = [];

  rows.forEach((row, i) => {
    const line = i + 2; // 1-based + header row, for error messages
    // Spreadsheet cells that ExcelJS parsed as numbers lost a leading zero:
    // CSV "08123..." arrives as the number 8123... Recover the Indonesian
    // local format: a numeric cell starting with 8 was typed as 08xx.
    const phoneCell = row[phoneCol];
    const raw = String(phoneCell ?? "").trim();
    if (!raw) {
      skipped++;
      return;
    }
    const phoneInput =
      typeof phoneCell === "number" && raw.startsWith("8") ? `0${raw}` : raw;
    const parsed = contactCreateSchema.safeParse({
      phone: phoneInput,
      ...(nameCol && String(row[nameCol] ?? "").trim()
        ? { name: String(row[nameCol]).trim() }
        : {}),
      ...(emailCol && String(row[emailCol] ?? "").trim()
        ? { email: String(row[emailCol]).trim() }
        : {}),
      ...(notesCol && String(row[notesCol] ?? "").trim()
        ? { notes: String(row[notesCol]).trim() }
        : {}),
    });
    if (!parsed.success) {
      skipped++;
      if (errors.length < 10) {
        errors.push(`Baris ${line}: nomor "${phoneInput.slice(0, 25)}" tidak valid.`);
      }
      return;
    }
    let phone: string;
    try {
      phone = normalizePhone(parsed.data.phone);
    } catch {
      skipped++;
      if (errors.length < 10) {
        errors.push(`Baris ${line}: nomor "${phoneInput.slice(0, 25)}" tidak valid.`);
      }
      return;
    }
    if (seen.has(phone)) {
      skipped++;
      return;
    }
    seen.add(phone);
    batch.push({
      ...parsed.data,
      phone,
      categoryNames: categoryCol ? splitMulti(row[categoryCol]) : [],
      tagNames: tagsCol ? splitMulti(row[tagsCol]) : [],
    });
  });

  if (batch.length > MAX_IMPORT_ROWS) {
    throw new HttpError("VALIDATION_ERROR", "Impor maksimal 10.000 baris.");
  }

  if (batch.length === 0) {
    return { created: 0, updated: 0, skipped, errors };
  }

  // Resolve every name in the file to an id before writing contacts, so
  // link rows reference real ids.
  const [tagIdByName, categoryIdByName] = await Promise.all([
    resolveTaxonomyIds(tenantId, "tag", batch.flatMap((r) => r.tagNames)),
    resolveTaxonomyIds(tenantId, "category", batch.flatMap((r) => r.categoryNames)),
  ]);

  const existing = await prisma.contact.findMany({
    where: { tenantId, phone: { in: batch.map((r) => r.phone) } },
    select: { id: true, phone: true },
  });
  const existingByPhone = new Map(existing.map((c) => [c.phone, c.id]));

  let created = 0;
  const fresh = batch.filter((r) => !existingByPhone.has(r.phone));
  if (fresh.length > 0) {
    await prisma.contact.createMany({
      data: fresh.map((r) => ({
        tenantId,
        phone: r.phone,
        ...(r.name ? { name: r.name } : {}),
        ...(r.email ? { email: r.email } : {}),
        ...(r.notes ? { notes: r.notes } : {}),
        source: "Import Kontak",
      })),
    });
    created = fresh.length;
  }

  // Existing contacts: update the fields the row provides (never blank out
  // data the file left empty).
  let updated = 0;
  for (const r of batch) {
    const id = existingByPhone.get(r.phone);
    if (!id) continue;
    const data: Prisma.ContactUpdateInput = {};
    if (r.name) data.name = r.name;
    if (r.email) data.email = r.email;
    if (r.notes) data.notes = r.notes;
    if (Object.keys(data).length > 0) {
      await prisma.contact.update({ where: { id }, data });
    }
    updated++;
  }

  // Link tags/categories for every row (created + updated). Merge semantics:
  // skipDuplicates keeps links the contact already has.
  const byPhone = await prisma.contact.findMany({
    where: { tenantId, phone: { in: batch.map((r) => r.phone) } },
    select: { id: true, phone: true },
  });
  const idByPhone = new Map(byPhone.map((c) => [c.phone, c.id]));
  const categoryLinks: { tenantId: string; contactId: string; categoryId: string }[] = [];
  const tagLinks: { tenantId: string; contactId: string; tagId: string }[] = [];
  for (const r of batch) {
    const contactId = idByPhone.get(r.phone);
    if (!contactId) continue;
    for (const name of r.categoryNames) {
      const categoryId = categoryIdByName.get(name.toLowerCase());
      if (categoryId) categoryLinks.push({ tenantId, contactId, categoryId });
    }
    for (const name of r.tagNames) {
      const tagId = tagIdByName.get(name.toLowerCase());
      if (tagId) tagLinks.push({ tenantId, contactId, tagId });
    }
  }
  await Promise.all([
    categoryLinks.length > 0
      ? prisma.contactCategory.createMany({ data: categoryLinks, skipDuplicates: true })
      : Promise.resolve(),
    tagLinks.length > 0
      ? prisma.contactTag.createMany({ data: tagLinks, skipDuplicates: true })
      : Promise.resolve(),
  ]);

  return { created, updated, skipped, errors };
}

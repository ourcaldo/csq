// Preflight ZIP archives (DOCX/XLSX) before parsers materialize every entry.
// Reads only the central directory and rejects archives whose declared
// uncompressed total or entry count exceeds the bound.

export const DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_ZIP_ENTRIES = 5000;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;

export function assertZipWithinLimits(
  buffer: Buffer,
  limits?: { maxUncompressedBytes?: number; maxEntries?: number }
): void {
  const maxBytes = limits?.maxUncompressedBytes ?? DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES;
  const maxEntries = limits?.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const minEocd = Math.max(0, buffer.length - 22 - 65535);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minEocd; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Arsip dokumen tidak valid.");

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (
    totalEntries === ZIP64_SENTINEL_16 ||
    centralSize === ZIP64_SENTINEL_32 ||
    centralOffset === ZIP64_SENTINEL_32
  ) {
    throw new Error("Dokumen terlalu besar untuk diproses.");
  }
  if (totalEntries > maxEntries) {
    throw new Error(`Dokumen memiliki terlalu banyak bagian (${totalEntries}).`);
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new Error("Arsip dokumen rusak.");
  }

  let offset = centralOffset;
  let uncompressedTotal = 0;
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error("Arsip dokumen rusak.");
    }
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32
    ) {
      throw new Error("Dokumen terlalu besar untuk diproses.");
    }
    uncompressedTotal += uncompressedSize;
    if (uncompressedTotal > maxBytes) {
      throw new Error("Isi dokumen terlalu besar setelah dekompresi.");
    }
    offset += 46 + nameLen + extraLen + commentLen;
    if (offset > buffer.length) throw new Error("Arsip dokumen rusak.");
  }
}

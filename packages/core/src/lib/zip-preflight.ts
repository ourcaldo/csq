// Preflight ZIP archives (DOCX/XLSX) before parsers materialize every entry.
// Reads the central directory, bounds the declared sizes, and inflates each
// entry with a hard output limit so a lying size header cannot hide a bomb.

import { inflateRawSync } from "node:zlib";

export const DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_ZIP_ENTRIES = 5000;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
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
    const flags = buffer.readUInt16LE(offset + 8);
    const compression = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localOffset === ZIP64_SENTINEL_32
    ) {
      throw new Error("Dokumen terlalu besar untuk diproses.");
    }
    if ((flags & 0x1) !== 0) {
      throw new Error("Dokumen terenkripsi tidak didukung.");
    }
    if (uncompressedTotal + uncompressedSize > maxBytes) {
      throw new Error("Isi dokumen terlalu besar setelah dekompresi.");
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error("Arsip dokumen rusak.");
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error("Arsip dokumen rusak.");
    const remaining = maxBytes - uncompressedTotal;
    if (compression === 0) {
      if (compressedSize > remaining) {
        throw new Error("Isi dokumen terlalu besar setelah dekompresi.");
      }
      uncompressedTotal += compressedSize;
    } else if (compression === 8) {
      let inflated: Buffer;
      try {
        inflated = inflateRawSync(buffer.subarray(dataStart, dataEnd), {
          maxOutputLength: Math.max(1, remaining + 1),
        });
      } catch {
        throw new Error("Isi dokumen terlalu besar setelah dekompresi.");
      }
      uncompressedTotal += inflated.length;
      if (uncompressedTotal > maxBytes) {
        throw new Error("Isi dokumen terlalu besar setelah dekompresi.");
      }
    } else {
      throw new Error("Metode kompresi dokumen tidak didukung.");
    }
    offset += 46 + nameLen + extraLen + commentLen;
    if (offset > buffer.length) throw new Error("Arsip dokumen rusak.");
  }
}

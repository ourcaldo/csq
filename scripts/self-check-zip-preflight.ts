import assert from "node:assert/strict";
import { assertZipWithinLimits } from "../packages/core/src/lib/zip-preflight";

function eocd(entries: number, centralSize: number, centralOffset: number): Buffer {
  const buf = Buffer.alloc(22);
  buf.writeUInt32LE(0x06054b50, 0);
  buf.writeUInt16LE(entries, 8);
  buf.writeUInt16LE(entries, 10);
  buf.writeUInt32LE(centralSize, 12);
  buf.writeUInt32LE(centralOffset, 16);
  return buf;
}

// Empty ZIP is valid.
assert.doesNotThrow(() => assertZipWithinLimits(eocd(0, 0, 0)));

// A declared 60 MB uncompressed entry exceeds the default 50 MB cap.
const central = Buffer.alloc(47);
central.writeUInt32LE(0x02014b50, 0);
central.writeUInt32LE(1, 20);
central.writeUInt32LE(60 * 1024 * 1024, 24);
central.writeUInt16LE(1, 28);
central.write("a", 46, "utf8");
const archive = Buffer.concat([central, eocd(1, 47, 0)]);
assert.throws(() => assertZipWithinLimits(archive), /dekompresi/);

// Entry-count cap.
assert.throws(
  () => assertZipWithinLimits(eocd(6000, 0, 0), { maxEntries: 5000 }),
  /terlalu banyak/
);

console.log("all zip-preflight checks passed");

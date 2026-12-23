import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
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

// A deflated entry that lies about its uncompressed size still fails when the
// actual inflate output exceeds the cap.
const name = Buffer.from("word/document.xml");
const compressed = deflateRawSync(Buffer.alloc(60 * 1024 * 1024));
const local = Buffer.alloc(30 + name.length);
local.writeUInt32LE(0x04034b50, 0);
local.writeUInt16LE(8, 8);
local.writeUInt32LE(compressed.length, 18);
local.writeUInt32LE(1, 22);
local.writeUInt16LE(name.length, 26);
name.copy(local, 30);
const central = Buffer.alloc(46 + name.length);
central.writeUInt32LE(0x02014b50, 0);
central.writeUInt16LE(8, 10);
central.writeUInt32LE(compressed.length, 20);
central.writeUInt32LE(1, 24);
central.writeUInt16LE(name.length, 28);
central.writeUInt32LE(0, 42);
name.copy(central, 46);
const archive = Buffer.concat([
  local,
  compressed,
  central,
  eocd(1, central.length, local.length + compressed.length),
]);
assert.throws(() => assertZipWithinLimits(archive), /dekompresi/);

// Entry-count cap.
assert.throws(
  () => assertZipWithinLimits(eocd(6000, 0, 0), { maxEntries: 5000 }),
  /terlalu banyak/
);

console.log("all zip-preflight checks passed");

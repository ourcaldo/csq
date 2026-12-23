import net from "node:net";

// Shared IP classification for SSRF guards (HTTP and SMTP). Blocks loopback,
// private, link-local, multicast, reserved, and IPv4-mapped/transition IPv6
// literals. Any unparseable value is blocked (fail closed).

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function ipv4TailGroups(part: string): string | null {
  const bytes = parseIPv4(part);
  if (!bytes) return null;
  const hi = ((bytes[0] ?? 0) << 8) | (bytes[1] ?? 0);
  const lo = ((bytes[2] ?? 0) << 8) | (bytes[3] ?? 0);
  return `${hi.toString(16)}:${lo.toString(16)}`;
}

function parseIPv6(ip: string): number[] | null {
  let raw = ip.toLowerCase();
  if (raw.includes("%")) return null; // zone identifiers are not accepted
  const lastColon = raw.lastIndexOf(":");
  if (lastColon >= 0 && raw.slice(lastColon + 1).includes(".")) {
    const groups = ipv4TailGroups(raw.slice(lastColon + 1));
    if (!groups) return null;
    raw = `${raw.slice(0, lastColon + 1)}${groups}`;
  }
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const valid = (group: string) => /^[0-9a-f]{1,4}$/.test(group);
  if (!left.every(valid) || !right.every(valid)) return null;
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }
  const bytes: number[] = [];
  for (const group of groups) {
    const n = parseInt(group, 16);
    if (!Number.isInteger(n) || n < 0 || n > 0xffff) return null;
    bytes.push((n >> 8) & 0xff, n & 0xff);
  }
  return bytes;
}

function isBlockedIPv4(bytes: readonly number[]): boolean {
  const a = bytes[0] ?? 0;
  const b = bytes[1] ?? 0;
  const c = bytes[2] ?? 0;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast / reserved / broadcast
  );
}

function isBlockedIPv6(bytes: readonly number[]): boolean {
  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  const b2 = bytes[2] ?? 0;
  const b3 = bytes[3] ?? 0;
  const zero = (from: number, to: number) => bytes.slice(from, to).every((b) => b === 0);
  if (zero(0, 16)) return true; // ::
  if (zero(0, 15) && bytes[15] === 1) return true; // ::1
  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96).
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return true;
  if (zero(0, 12)) return true;
  // NAT64, 6to4, Teredo transition ranges.
  if (b0 === 0x00 && b1 === 0x64 && b2 === 0xff && b3 === 0x9b) return true;
  if (b0 === 0x20 && b1 === 0x02) return true;
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) return true;
  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8.
  if ((b0 & 0xfe) === 0xfc) return true;
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return true;
  if (b0 === 0xff) return true;
  // Documentation, benchmarking, and discard-only ranges.
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8) return true;
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x00 && b3 === 0x02) return true;
  if (b0 === 0x01 && b1 === 0x00) return true;
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const trimmed = ip.trim();
  if (!trimmed) return true;
  if (net.isIPv4(trimmed)) {
    const bytes = parseIPv4(trimmed);
    return bytes ? isBlockedIPv4(bytes) : true;
  }
  if (net.isIPv6(trimmed)) {
    const bytes = parseIPv6(trimmed);
    return bytes ? isBlockedIPv6(bytes) : true;
  }
  return true;
}

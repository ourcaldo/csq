import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { checkRateLimit } from "@attcos/core/lib/rate-limit";
import { safeFetch } from "@attcos/core/lib/ssrf-guard";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

type LinkPreview = {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
};

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
const MAX_HTML_BYTES = 256 * 1024;
const cache = new Map<string, { expiresAt: number; data: LinkPreview }>();

function cacheGet(key: string): LinkPreview | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function cacheSet(key: string, data: LinkPreview): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos" || lower === "#39") return "'";
    if (lower === "nbsp") return " ";
    if (lower.startsWith("#x")) {
      const code = parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    if (lower.startsWith("#")) {
      const code = parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return match;
  });
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  for (const match of tag.matchAll(re)) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    attrs[name] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attrs;
}

function findMeta(html: string, keys: string[]): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = parseAttributes(tag);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if (keys.includes(key) && attrs.content?.trim()) {
      return decodeEntities(attrs.content.trim());
    }
  }
  return null;
}

function resolveHttpUrl(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function readCappedText(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function fetchPreview(rawUrl: string): Promise<LinkPreview> {
  const res = await safeFetch(rawUrl, { timeoutMs: 5000, maxRedirects: 3 });
  const finalUrl = res.url || rawUrl;
  let host = rawUrl;
  try {
    host = new URL(finalUrl).hostname;
  } catch {
    // Keep rawUrl as the fallback label.
  }
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
    await res.body?.cancel().catch(() => undefined);
    return { url: finalUrl, title: host, description: null, image: null, siteName: host };
  }
  const html = await readCappedText(res, MAX_HTML_BYTES);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title =
    findMeta(html, ["og:title", "twitter:title"]) ??
    (titleTag ? decodeEntities(titleTag.replace(/\s+/g, " ").trim()) : null);
  const description = findMeta(html, ["og:description", "twitter:description", "description"]);
  const siteName = findMeta(html, ["og:site_name", "application-name"]) ?? host;
  const rawImage = findMeta(html, ["og:image", "twitter:image", "twitter:image:src"]);
  const image = rawImage ? resolveHttpUrl(rawImage, finalUrl) : null;
  return {
    url: finalUrl,
    title: title || null,
    description: description || null,
    image,
    siteName,
  };
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<LinkPreview>>
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return respondError(res, "METHOD_NOT_ALLOWED", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  if (!requirePermission(session, "inbox.lihat")) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya akses percakapan.");
  }
  requireTenant(session);
  if (!checkRateLimit(`link-preview:${session.user.id}`, 60, 60_000)) {
    return respondError(res, "RATE_LIMITED", "Terlalu banyak permintaan pratinjau tautan.");
  }
  const raw = req.query.url;
  const rawUrl = Array.isArray(raw) ? raw[0] : raw;
  if (!rawUrl || typeof rawUrl !== "string" || rawUrl.length > 2048) {
    return respondError(res, "VALIDATION_ERROR", "URL tidak valid.");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return respondError(res, "VALIDATION_ERROR", "URL tidak valid.");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    (parsed.port && parsed.port !== "80" && parsed.port !== "443")
  ) {
    return respondError(res, "VALIDATION_ERROR", "URL tidak dapat dipratinjau.");
  }
  const key = parsed.toString();
  const cached = cacheGet(key);
  if (cached) return res.status(200).json(apiOk(cached));
  try {
    const data = await fetchPreview(key);
    cacheSet(key, data);
    return res.status(200).json(apiOk(data));
  } catch {
    return respondError(res, "VALIDATION_ERROR", "Tautan tidak dapat dipratinjau.");
  }
}

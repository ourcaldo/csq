import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@attcos/core/lib/db";
import { withSystemContext } from "@attcos/core/lib/tenant-context";
import { checkRateLimit } from "@attcos/core/lib/rate-limit";
import { clientIp } from "@attcos/core/lib/client-ip";

// Public media serving (plan 3.2.1). UNAUTHENTICATED by design: Meta's Cloud
// API fetcher must reach the image over HTTPS, so this route carries the same
// trust level as any hosted marketing image - the unguessable UUID id is the
// access control, rows are immutable, and the bytes are tenant promo imagery.
// Long immutable cache because ids never change content.

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  const { id } = req.query;
  if (req.method !== "GET" || typeof id !== "string") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  // L14: per-IP rate limit - each request is a DB fetch; without a cap the
  // public route doubles as a query-amplification tool.
  if (!checkRateLimit(`media:${clientIp(req)}`, 120, 60_000)) {
    res.status(429).send("Too Many Requests");
    return;
  }

  // UUID-addressed fetch crosses tenants by design: bypass context
  // (PRD 16 SEC-1).
  const asset = await withSystemContext(async () =>
    prisma.mediaAsset.findUnique({ where: { id } })
  );
  if (!asset) {
    res.status(404).send("Not Found");
    return;
  }

  // L14: ETag from the immutable id + size, so repeat fetches (Meta refetching
  // the same media) revalidate with a cheap 304 instead of a full body.
  const etag = `"${asset.id}-${asset.byteSize}"`;
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  if (req.headers["if-none-match"] === etag) {
    res.status(304).end();
    return;
  }

  res.setHeader("Content-Type", asset.mimeType);
  // L14: the real byte length, not the DB byteSize - a mismatch truncated the
  // response.
  res.setHeader("Content-Length", String(asset.data.length));
  // Content-injection hardening (audit run-1): never let a stored asset
  // execute in the browser. nosniff everywhere, and non-image bytes download
  // instead of render even if a script-executable mime slipped into storage.
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Audit run-3 (media.inline-svg-any-user-bytes): only rasters render
  // inline - image/svg+xml executes script when navigated to directly.
  if (!INLINE_SAFE.has(asset.mimeType)) {
    res.setHeader("Content-Disposition", "attachment");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  }
  res.end(asset.data);
}

// Inline-safe = raster images only (SVG is a script-executing document).
const INLINE_SAFE = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

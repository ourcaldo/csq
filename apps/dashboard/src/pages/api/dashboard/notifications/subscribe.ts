import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getAuthSession } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";

// PRD 30: store / remove one Web Push subscription for the CALLING user.
// Self-service: userId always comes from the session, never the body. The
// endpoint is unique globally, so re-subscribing the same browser upserts
// instead of duplicating (a shared device that changes accounts moves the
// row to the new user).

const subscribeSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({
    p256dh: z.string().min(1).max(500),
    auth: z.string().min(1).max(500),
  }),
});

const unsubscribeSchema = z.object({
  endpoint: z.string().url().max(2000),
});

// Audit 2026-11-29 M17: browsers only ever register push-service endpoints
// (FCM for Chrome/Edge, updates.push.services.mozilla.com for Firefox,
// web.push.apple.com for Safari, *.notify.windows.com for WNS). Anything
// else would make the worker POST inbound-message payloads (customer PII)
// to an attacker-chosen URL. https enforced separately.
const ALLOWED_PUSH_HOSTS: RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^[a-z0-9-]+\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
];

const MAX_SUBSCRIPTIONS_PER_USER = 10;

function isAllowedPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  return ALLOWED_PUSH_HOSTS.some((re) => re.test(url.hostname));
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ subscribed: boolean }>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (req.method === "POST") {
      const parsed = subscribeSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", "Langganan push tidak valid.");
      }
      if (!isAllowedPushEndpoint(parsed.data.endpoint)) {
        return respondError(res, "VALIDATION_ERROR", "Endpoint push tidak didukung.");
      }
      // Audit 2026-11-29 M17: per-user cap so one member cannot turn the
      // worker's dispatch into a fan-out at will. Re-registering an endpoint
      // this user already owns does not consume a new slot.
      const existing = await prisma.pushSubscription.findUnique({
        where: { endpoint: parsed.data.endpoint },
        select: { userId: true },
      });
      if (existing?.userId !== session.user.id) {
        const count = await prisma.pushSubscription.count({
          where: { tenantId, userId: session.user.id },
        });
        if (count >= MAX_SUBSCRIPTIONS_PER_USER) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            `Maksimal ${MAX_SUBSCRIPTIONS_PER_USER} langganan notifikasi per pengguna.`
          );
        }
      }
      await prisma.pushSubscription.upsert({
        where: { endpoint: parsed.data.endpoint },
        update: {
          tenantId,
          userId: session.user.id,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
        },
        create: {
          tenantId,
          userId: session.user.id,
          endpoint: parsed.data.endpoint,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
        },
      });
      return res.status(200).json(apiOk({ subscribed: true }));
    }
    if (req.method === "DELETE") {
      const parsed = unsubscribeSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", "Langganan push tidak valid.");
      }
      // Scoped to the caller: a user can only remove their own row.
      await prisma.pushSubscription.deleteMany({
        where: { endpoint: parsed.data.endpoint, userId: session.user.id, tenantId },
      });
      return res.status(200).json(apiOk({ subscribed: false }));
    }
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}

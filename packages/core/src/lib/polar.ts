import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";
import { HttpError } from "@csq/core/lib/queries";

// Polar API client (PRD 35). Deliberately fetch + zod, no SDK - the same
// boundary pattern as llm-runtime.ts. POLAR_MODE selects the base URL AND
// which token is valid (Polar tokens are per-environment); sandbox is the
// safe default when the env is unset.

const BASE_URLS = {
  sandbox: "https://sandbox-api.polar.sh/v1",
  production: "https://api.polar.sh/v1",
} as const;

function polarBaseUrl(): string {
  return process.env.POLAR_MODE === "production"
    ? BASE_URLS.production
    : BASE_URLS.sandbox;
}

export function polarConfigured(): boolean {
  return !!process.env.POLAR_ACCESS_TOKEN;
}

// Bearer-authenticated JSON call. Non-2xx surfaces a plain Error with the
// Polar problem detail (caller maps to the right HTTP shape).
async function polarRequest<T>(
  path: string,
  parse: (raw: unknown) => T,
  init?: { method?: string; body?: unknown }
): Promise<T> {
  const token = process.env.POLAR_ACCESS_TOKEN;
  if (!token) {
    throw new HttpError("INTERNAL_ERROR", "Polar belum dikonfigurasi (POLAR_ACCESS_TOKEN).");
  }
  const res = await fetch(`${polarBaseUrl()}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Polar ${res.status}: ${text.slice(0, 300)}`);
  }
  return parse(JSON.parse(text));
}

// ── Checkout ──

const checkoutResponseSchema = z.object({ url: z.string().url() });

// Create a hosted checkout for one plan product. external_customer_id ties
// the Polar customer to the tenant so later checkouts (plan change) extend
// the same customer; metadata rides onto the resulting subscription.
export async function createPolarCheckout(input: {
  productId: string;
  externalCustomerId: string;
  customerEmail: string;
  successUrl: string;
  metadata: Record<string, string>;
}): Promise<string> {
  const checkout = await polarRequest(
    "/checkouts/",
    checkoutResponseSchema.parse,
    {
      method: "POST",
      body: {
        products: [input.productId],
        external_customer_id: input.externalCustomerId,
        customer_email: input.customerEmail,
        success_url: input.successUrl,
        metadata: input.metadata,
      },
    }
  );
  return checkout.url;
}

// ── Portal session ──

const portalResponseSchema = z.object({ customer_portal_url: z.string().url() });

export async function createPolarPortalSession(
  externalCustomerId: string
): Promise<string> {
  const session = await polarRequest(
    "/customer-sessions/",
    portalResponseSchema.parse,
    { method: "POST", body: { external_customer_id: externalCustomerId } }
  );
  return session.customer_portal_url;
}

// ── Subscription management ──

// cancel_at_period_end=true ends the subscription at the current period's
// close; false reverses a scheduled cancellation (Polar semantics).
export async function setPolarCancelAtPeriodEnd(
  subscriptionId: string,
  cancel: boolean
): Promise<void> {
  await polarRequest(
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
    () => undefined,
    { method: "PATCH", body: { cancel_at_period_end: cancel } }
  );
}

// ── Webhook verification (Standard Webhooks spec, Polar variant) ──
// Signed content is `${webhook-id}.${webhook-timestamp}.${rawBody}` with
// HMAC-SHA256, key = base64-decoded secret after the `whsec_` prefix.
// Polar also accepts a legacy form where the key is the base64 of the FULL
// secret string; both are tried, timing-safe compared.

function verifySig(key: Buffer, id: string, timestamp: string, body: string, signature: string): boolean {
  const signed = `${id}.${timestamp}.${body}`;
  const expected = createHmac("sha256", key).update(signed).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyPolarWebhook(
  rawBody: string,
  headers: Record<string, string | string[] | undefined>
): boolean {
  const secret = process.env.POLAR_WEBHOOK_SECRET?.trim();
  if (!secret) return false;
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signatureHeader = headers["webhook-signature"];
  if (!id || !timestamp || !signatureHeader) return false;
  const idStr = Array.isArray(id) ? id[0] : id;
  const tsStr = Array.isArray(timestamp) ? timestamp[0] : timestamp;
  const sigStr = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
  if (!idStr || !tsStr || !sigStr) return false;
  const signatures = sigStr
    .split(" ")
    .map((s: string) => s.trim())
    .filter((s: string) => s.startsWith("v1,"))
    .map((s: string) => s.slice(3));
  // Modern: key = the raw bytes behind the base64 after `whsec_`. Legacy:
  // key = base64(utf8 secret) used as an ASCII string. Keys stay Buffers so
  // binary secrets survive.
  const modernKey = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice(6), "base64")
    : Buffer.from(secret, "utf8");
  const legacyKey = Buffer.from(Buffer.from(secret, "utf8").toString("base64"), "utf8");
  return signatures.some(
    (sig) =>
      verifySig(modernKey, idStr, tsStr, rawBody, sig) ||
      verifySig(legacyKey, idStr, tsStr, rawBody, sig)
  );
}

// ── Webhook event schema ──
// Only subscription events carry the activation logic. The type check is
// load-bearing: checkout.* payloads also have id/status/product (status
// "open"), and an earlier version of this schema matched them, activating a
// plan the moment a checkout OPENED. Non-subscription types now fail the
// parse and are acknowledged + ignored by the route.

export const polarSubscriptionEventSchema = z.object({
  type: z.string().refine((t) => t.startsWith("subscription."), {
    message: "not a subscription event",
  }),
  data: z.object({
    id: z.string(),
    status: z.string(),
    current_period_end: z.string().datetime().nullable().optional(),
    cancel_at_period_end: z.boolean().optional(),
    product: z.object({ id: z.string() }),
    customer: z.object({ id: z.string() }).nullable().optional(),
    metadata: z.record(z.unknown()).nullable().optional(),
  }),
});

export type PolarSubscriptionEvent = z.infer<typeof polarSubscriptionEventSchema>;

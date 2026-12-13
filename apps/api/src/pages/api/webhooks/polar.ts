import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@csq/core/lib/db";
import { withTenantContext } from "@csq/core/lib/tenant-context";
import { logAction } from "@csq/core/lib/audit";
import {
  polarSubscriptionEventSchema,
  verifyPolarWebhook,
} from "@csq/core/lib/polar";

// Polar webhook (PRD 35). UNAUTHENTICATED - Polar calls it; the signature is
// the only authentication (Standard Webhooks HMAC). Raw body needed for the
// signature, so the Next.js parser is off and the body is capped.
//
// Activation model: Tenant.planId stays the single entitlement source. A
// subscription event maps its product back to a Plan, sets the plan, upserts
// the PolarSubscription bookkeeping row, closes any open plan request, and
// records a PAID invoice for the new period. `revoked` drops the tenant to
// Free (planId = NULL). Events are idempotent by their webhook-timestamp:
// an older (or repeated) event never overwrites newer state.

export const config = { api: { bodyParser: false } };

const MAX_BODY_BYTES = 256 * 1024;

function readRawBody(req: NextApiRequest): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("Body exceeds the 256 KB cap."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).send("Method Not Allowed");
  }

  let raw: Buffer;
  try {
    raw = await readRawBody(req);
  } catch {
    return res.status(413).send("Payload Too Large");
  }
  const body = raw.toString("utf8");
  const headers = req.headers as Record<string, string | string[] | undefined>;

  if (!verifyPolarWebhook(body, headers)) {
    return res.status(403).send("Invalid signature");
  }

  const parsedJson: unknown = (() => {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  })();
  const parsed = polarSubscriptionEventSchema.safeParse(parsedJson);
  if (!parsed.success) {
    // Unknown/other event shapes (order.*, checkout.*): acknowledge so Polar
    // does not retry, and log for the operator.
    console.log("[polar] ignored event (shape)", (parsedJson as { type?: string } | null)?.type ?? "unknown");
    return res.status(200).json({ ok: true, ignored: true });
  }

  const event = parsed.data;
  const eventAt = Number(headers["webhook-timestamp"]) * 1000;
  const eventTime = Number.isFinite(eventAt) ? new Date(eventAt) : new Date();

  // Which tenant? The checkout metadata carries tenantId (PRD 35); fall back
  // to the bookkeeping row when an event predates/omits metadata.
  const metaTenantId =
    typeof event.data.metadata?.tenantId === "string" ? event.data.metadata.tenantId : null;
  const existing = await prisma.polarSubscription.findFirst({
    where: metaTenantId
      ? { OR: [{ tenantId: metaTenantId }, { polarSubscriptionId: event.data.id }] }
      : { polarSubscriptionId: event.data.id },
    select: { tenantId: true, polarSubscriptionId: true, currentPeriodEnd: true, lastEventAt: true },
  });
  const tenantId = metaTenantId ?? existing?.tenantId ?? null;
  if (!tenantId) {
    console.log(`[polar] ${event.type}: no tenant mapping (sub ${event.data.id})`);
    return res.status(200).json({ ok: true, ignored: true });
  }

  // Idempotency: an event older than the last applied one is a resend.
  if (existing?.lastEventAt && existing.lastEventAt.getTime() >= eventTime.getTime()) {
    return res.status(200).json({ ok: true, duplicate: true });
  }

  const plan = await prisma.plan.findFirst({
    where: { polarProductId: event.data.product.id },
    select: { id: true, name: true, priceIdr: true },
  });

  await withTenantContext(tenantId, async () => {
    if (event.type === "subscription.revoked") {
      await prisma.tenant.update({
        where: { id: tenantId },
        data: { planId: null, overduePlanId: null },
      });
      await prisma.polarSubscription.upsert({
        where: { tenantId },
        create: {
          tenantId,
          polarSubscriptionId: event.data.id,
          polarCustomerId: event.data.customer?.id ?? "",
          polarProductId: event.data.product.id,
          status: event.data.status,
          currentPeriodEnd: event.data.current_period_end ? new Date(event.data.current_period_end) : null,
          cancelAtPeriodEnd: event.data.cancel_at_period_end ?? false,
          lastEventAt: eventTime,
        },
        update: { status: event.data.status, lastEventAt: eventTime },
      });
      await logAction({
        tenantId,
        agentId: null,
        action: "billing.subscription_revoked",
        entityType: "Tenant",
        entityId: tenantId,
        approvalStatus: "NONE",
        afterValue: { subscriptionId: event.data.id, status: event.data.status },
      });
      return;
    }

    if (event.type === "subscription.canceled") {
      // Cancelled-at-period-end: access continues until revocation.
      await prisma.polarSubscription.upsert({
        where: { tenantId },
        create: {
          tenantId,
          polarSubscriptionId: event.data.id,
          polarCustomerId: event.data.customer?.id ?? "",
          polarProductId: event.data.product.id,
          status: event.data.status,
          currentPeriodEnd: event.data.current_period_end ? new Date(event.data.current_period_end) : null,
          cancelAtPeriodEnd: event.data.cancel_at_period_end ?? true,
          lastEventAt: eventTime,
        },
        update: {
          status: event.data.status,
          cancelAtPeriodEnd: event.data.cancel_at_period_end ?? true,
          currentPeriodEnd: event.data.current_period_end ? new Date(event.data.current_period_end) : undefined,
          lastEventAt: eventTime,
        },
      });
      await logAction({
        tenantId,
        agentId: null,
        action: "billing.subscription_canceled",
        entityType: "Tenant",
        entityId: tenantId,
        approvalStatus: "NONE",
        afterValue: { subscriptionId: event.data.id, status: event.data.status },
      });
      return;
    }

    // subscription.active / subscription.updated / anything else carrying a
    // live subscription: activate or change the plan.
    if (!plan) {
      console.log(
        `[polar] ${event.type}: product ${event.data.product.id} has no Plan mapping - tenant ${tenantId} unchanged`
      );
      return;
    }
    const periodEnd = event.data.current_period_end ? new Date(event.data.current_period_end) : null;
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { planId: plan.id, overduePlanId: null },
    });
    await prisma.polarSubscription.upsert({
      where: { tenantId },
      create: {
        tenantId,
        polarSubscriptionId: event.data.id,
        polarCustomerId: event.data.customer?.id ?? "",
        polarProductId: event.data.product.id,
        status: event.data.status,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: event.data.cancel_at_period_end ?? false,
        lastEventAt: eventTime,
      },
      update: {
        polarSubscriptionId: event.data.id,
        polarCustomerId: event.data.customer?.id ?? undefined,
        polarProductId: event.data.product.id,
        status: event.data.status,
        currentPeriodEnd: periodEnd ?? undefined,
        cancelAtPeriodEnd: event.data.cancel_at_period_end ?? false,
        lastEventAt: eventTime,
      },
    });
    // The manual request path is superseded once payment activates the plan.
    await prisma.planRequest.updateMany({
      where: { tenantId, status: { in: ["NEW", "CONTACTED"] } },
      data: { status: "DONE", handledAt: new Date() },
    });
    // PAID invoice per period. periodStart = the previous period's end (the
    // renewal boundary) or now for the first activation; amount is the plan's
    // tenant-facing IDR price, reference is the Polar subscription.
    const periodStart =
      existing?.currentPeriodEnd && periodEnd && existing.currentPeriodEnd < periodEnd
        ? existing.currentPeriodEnd
        : new Date();
    if (periodEnd && periodEnd > periodStart) {
      await prisma.invoice
        .create({
          data: {
            tenantId,
            planId: plan.id,
            planName: plan.name,
            number: `POLAR-${event.data.id.slice(0, 8)}-${periodStart.toISOString().slice(0, 10)}`,
            periodStart,
            periodEnd,
            amountIdr: plan.priceIdr,
            status: "PAID",
            dueAt: periodStart,
            paidAt: new Date(),
            method: "Polar",
            reference: event.data.id,
          },
        })
        .catch(() => undefined); // duplicate period: already recorded
    }
    await logAction({
      tenantId,
        agentId: null,
      action: "billing.subscription_active",
      entityType: "Tenant",
      entityId: tenantId,
      approvalStatus: "NONE",
      afterValue: { subscriptionId: event.data.id, plan: plan.name, status: event.data.status },
    });
  });

  return res.status(200).json({ ok: true });
}

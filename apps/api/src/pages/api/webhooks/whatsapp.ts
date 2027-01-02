import type { NextApiRequest, NextApiResponse } from "next";
import type { Channel } from "@prisma/client";
import crypto from "crypto";
import prisma from "@attcos/core/lib/db";
import {
  withSystemContext,
  withTenantContext,
} from "@attcos/core/lib/tenant-context";
import { ingestInboundMessage } from "@attcos/core/lib/inbox";
import { processInboundWithAgent } from "@attcos/core/lib/agent-loop";
import { replyToNonText } from "@attcos/core/lib/agent-outbox";
import { isVisionImage } from "@attcos/core/lib/vision";
import { cloudApiConfigSchema } from "@attcos/core/types/whatsapp";
import type { ParsedInbound, ParsedStatus } from "@attcos/core/types/whatsapp";
import {
  parseCloudApiInbound,
  parseCloudApiStatuses,
  downloadCloudMedia,
} from "@attcos/core/services/whatsapp";
import {
  recordWebhookDiag,
  getWebhookDiags,
} from "@attcos/core/lib/webhook-diagnostics";
import { checkRateLimit } from "@attcos/core/lib/rate-limit";
import { clientIp } from "@attcos/core/lib/client-ip";
import {
  shouldScenarioOwnMessage,
  shouldScenarioOwnNewConversation,
} from "@attcos/core/lib/scenario-interactive";
import { registerScenarioEngine } from "@attcos/core/lib/scenario-engine";

// Register the scenario event bus in THIS route's bundle at module load. The
// health route's registration is not guaranteed to share the same webpack
// module instance as the webhook route in production builds.
registerScenarioEngine();

// WhatsApp Cloud API webhook. UNAUTHENTICATED - Meta calls it directly, so
// tenantId is resolved from the channel config (looked up by phone_number_id),
// NEVER from the session. Inbound messages are recorded, then the agent loop
// agent auto-reply loop is fired off (NOT awaited) so the 200 ACK returns
// within Meta's 5s timeout while the agent runs in the background.

// Meta posts the raw body and we need it for HMAC verification, so disable the
// Next.js body parser and read the stream ourselves.
export const config = { api: { bodyParser: false } };

// H3: this is the one unauthenticated endpoint that reads raw bytes, so the
// body is hard-capped. A declared content-length over the cap is rejected
// before reading; a streamed body that lies is destroyed at the cap.
const MAX_BODY_BYTES = 1024 * 1024;

function readRawBody(req: NextApiRequest): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("Body exceeds the 1 MB cap."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// X-Hub-Signature-256 = "sha256=<hex>". Constant-time compare against HMAC of
// the raw body with the channel's appSecret.
function verifySignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!signatureHeader) return false;
  const prefix = "sha256=";
  if (!signatureHeader.startsWith(prefix)) return false;
  const expected = signatureHeader.slice(prefix.length);
  const hmac = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  if (expected.length !== hmac.length) return false;
  return crypto.timingSafeEqual(
    Buffer.from(expected, "utf8"),
    Buffer.from(hmac, "utf8")
  );
}

function queryParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  // ── GET: webhook verification ──
  if (req.method === "GET") {
    // Rate limit the unauthenticated verification probe too (audit run-1
    // hardening): each request performs a token scan against the DB.
    const ip = clientIp(req);
    if (!checkRateLimit(`wh-verify:${ip}`, 30, 60_000)) {
      res.status(429).send("Too Many Requests");
      return;
    }
    const mode = queryParam(req.query["hub.mode"]);
    const challenge = queryParam(req.query["hub.challenge"]);
    const verifyToken = queryParam(req.query["hub.verify_token"]);
    if (mode !== "subscribe" || !verifyToken || !challenge) {
      res.status(403).send("Forbidden");
      return;
    }
    // PRD 15 amendment (owner 2026-11-24, tenant-own-WABA): ONE token per
    // TENANT (one Meta app per tenant), stored on the Tenant row and minted
    // at provisioning - never env, never per channel.
    const tenant = await withSystemContext(async () =>
      prisma.tenant.findUnique({
        where: { webhookVerifyToken: verifyToken },
        select: { id: true },
      })
    );
    if (tenant) {
      res.setHeader("Content-Type", "text/plain");
      res.status(200).send(challenge);
      return;
    }
    res.status(403).send("Forbidden");
    return;
  }

  // ── POST: inbound events ──
  if (req.method === "POST") {
    // Phase 7: per-IP burst guard on the unauthenticated inbound path
    // (in-memory, per-instance). Meta's real traffic sits far below this.
    const ip = clientIp(req);
    if (!checkRateLimit(`wh:${ip}`, 120, 60_000)) {
      res.status(429).send("Too Many Requests");
      return;
    }

    // H3: reject an oversized declared body before buffering anything.
    const declaredLength = Number(req.headers["content-length"]);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      res.status(413).send("Payload Too Large");
      return;
    }

    // Always read the body (needed for HMAC), and always ACK 200 quickly to
    // stay within Meta's 5s timeout. Invalid payloads → 200 + log, never an
    // error code (Meta would retry and spam).
    let raw: Buffer;
    try {
      raw = await readRawBody(req);
    } catch {
      res.status(200).send("EVENT_RECEIVED");
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      res.status(200).send("EVENT_RECEIVED");
      return;
    }

    const inboundMessages = parseCloudApiInbound(payload);
    const statusUpdates = parseCloudApiStatuses(payload);
    if (inboundMessages.length === 0 && statusUpdates.length === 0) {
      // Unknown event type - nothing to ingest. ACK and return.
      res.status(200).send("EVENT_RECEIVED");
      return;
    }

    // L9: group the batch by phone_number_id instead of discarding a mixed
    // batch with 400 (Meta retries non-2xx, so a persistently mixed batch was
    // never ingested). Each group resolves its own channel, and therefore its
    // own tenant app secret. The body carries ONE signature from the sending
    // Meta app, so every group's secret is verified against the same raw body;
    // a group whose channel/secret/signature does not check out is logged to
    // the webhook diagnostics and skipped while the rest still ingest.
    type EventGroup = { messages: ParsedInbound[]; statuses: ParsedStatus[] };
    const groups = new Map<string, EventGroup>();
    for (const m of inboundMessages) {
      const group = groups.get(m.phoneNumberId);
      if (group) group.messages.push(m);
      else groups.set(m.phoneNumberId, { messages: [m], statuses: [] });
    }
    for (const st of statusUpdates) {
      const group = groups.get(st.phoneNumberId);
      if (group) group.statuses.push(st);
      else groups.set(st.phoneNumberId, { messages: [], statuses: [st] });
    }

    // Signature header is shared by every group in the delivery.
    const sigHeader = req.headers["x-hub-signature-256"];
    const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;

    type ConfigParse = ReturnType<typeof cloudApiConfigSchema.safeParse>;
    type ResolvedGroup = {
      channel: Channel;
      config: ConfigParse;
      messages: ParsedInbound[];
      statuses: ParsedStatus[];
    };
    const resolvedGroups: ResolvedGroup[] = [];
    for (const [phoneNumberId, group] of groups) {
      // Cross-tenant lookup by phone id: bypass context (PRD 16 SEC-1).
      // Deterministic resolution (audit run-1,
      // channel-externalid-cross-tenant-race): query the identity COLUMN (the
      // global unique index backs it) with a stable order, never an unordered
      // findFirst on the config JSON path.
      const channel = await withSystemContext(async () =>
        prisma.channel.findFirst({
          where: {
            provider: "CLOUD_API",
            externalId: phoneNumberId,
            archivedAt: null,
          },
          orderBy: { createdAt: "asc" },
        })
      );
      if (!channel) {
        recordWebhookDiag({
          at: new Date().toISOString(),
          kind: "UNKNOWN_PHONE_ID",
          phoneId: phoneNumberId,
        });
        continue;
      }

      // Signature verification - fail-closed per group. Manual channels use
      // the tenant's own Meta app secret stored per channel; Embedded Signup
      // channels use the platform Meta app, so their HMAC secret comes from
      // META_APP_SECRET on the API service. The HMAC is verified against the
      // raw body with a constant-time compare.
      const config = cloudApiConfigSchema.safeParse(channel.config);
      const appSecret = config.success
        ? config.data.appSecret ||
          (config.data.embeddedSignup ? process.env.META_APP_SECRET : undefined)
        : undefined;
      if (!appSecret) {
        console.error(
          `[whatsapp-webhook] Channel ${channel.id} has no appSecret; skipping its inbound group (fail-closed).`
        );
        recordWebhookDiag({
          at: new Date().toISOString(),
          kind: "NO_SECRET",
          tenantId: channel.tenantId,
          phoneId: phoneNumberId,
        });
        continue;
      }
      if (!verifySignature(raw, signature, appSecret)) {
        // Record truncated signatures so the owner can compare what Meta sent
        // vs what we computed - the fastest way to distinguish "wrong app
        // secret" from "Meta is signing with something else" without server
        // log access.
        const expected = signature?.slice("sha256=".length, "sha256=".length + 16);
        const computed = crypto
          .createHmac("sha256", appSecret)
          .update(raw)
          .digest("hex")
          .slice(0, 16);
        recordWebhookDiag({
          at: new Date().toISOString(),
          kind: "SIG_MISMATCH",
          tenantId: channel.tenantId,
          phoneId: phoneNumberId,
          receivedSig: expected,
          computedSig: computed,
        });
        continue;
      }
      resolvedGroups.push({
        channel,
        config,
        messages: group.messages,
        statuses: group.statuses,
      });
    }

    // ACK FIRST, then ingest (D3). Meta requires the 200 within ~5s; ingest is
    // up to three DB writes per message and belongs after the ACK. Trade-off
    // (the standard Meta pattern): a crash between ACK and ingest loses that
    // one message - preferred over reprocessing duplicates, which the
    // (tenantId, waMessageId) unique index makes harmless anyway.
    res.status(200).send("EVENT_RECEIVED");

    // Delivery receipts: Meta accepts sends synchronously, but the final
    // delivered/failed result arrives here. Mark the outbox row FAILED with
    // Meta's reason so the inbox can show why a message did not arrive. Never
    // overwrite a FAILED row with a late sent/read event.
    for (const group of resolvedGroups) {
      const channel = group.channel;
      for (const st of group.statuses) {
        if (st.status !== "failed") continue;
        void withTenantContext(channel.tenantId, async () => {
          const error = st.error || "Pesan gagal dikirim ke pelanggan.";
          await prisma.outboundMessage.updateMany({
            where: { tenantId: channel.tenantId, waMessageId: st.waMessageId },
            data: { status: "FAILED", error: error.slice(0, 500) },
          });
        }).catch((err: unknown) => {
          console.error(
            `[whatsapp-webhook] status update failed for ${st.waMessageId}:`,
            err
          );
        });
      }
    }

    // Ingest each message via the shared path. Tenant comes from the channel,
    // never from message content. Then fire-and-forget the agent auto-reply
    // loop. A human-owned conversation makes the loop stand down (FR-AS-003).
    // A redelivery is skipped: no second agent turn, no second reply.
    for (const group of resolvedGroups) {
      const channel = group.channel;
      const configResult = group.config;
      for (const m of group.messages) {
        void withTenantContext(channel.tenantId, async () => {
          // Inbound image: download the bytes with the channel's token so the
          // inbox renders the photo. Failure falls back to the placeholder.
          let media: { bytes: Buffer; mimeType: string } | undefined;
          if (m.media && configResult.success && configResult.data.token) {
            media =
              (await downloadCloudMedia(
                configResult.data.token,
                m.media.externalId,
                m.media.mimeType
              )) ?? undefined;
          }
          const recorded = await ingestInboundMessage({
            channelId: channel.id,
            tenantId: channel.tenantId,
            from: m.from,
            body: m.body,
            kind: m.kind,
            waMessageId: m.waMessageId,
            receivedAt: m.timestamp,
            customerName: m.customerName,
            ...(m.replyToWaMessageId
              ? { replyToWaMessageId: m.replyToWaMessageId }
              : {}),
            ...(media ? { media } : {}),
            ...(m.interactive ? { interactive: m.interactive } : {}),
          });
          if (recorded.duplicate) return;
          // An active Menu scenario owns the reply (the menu itself). Skipping
          // the parallel AI turn avoids two messages racing on the conversation.
          if (
            m.kind === "text" &&
            !m.interactive &&
            (recorded.created
              ? await shouldScenarioOwnNewConversation(channel.tenantId, channel.id)
              : await shouldScenarioOwnMessage(channel.tenantId, channel.id))
          ) {
            return;
          }
          // D6 + vision (PRD 03 amendment 2026-11-12): real text and stored
          // images drive the LLM (the model reads the photo); all other media
          // gets one debounced courtesy reply. Reactions/system events are
          // stored and ignored.
          const visionImage =
            m.kind === "media" && media
              ? isVisionImage(media.mimeType, media.bytes.length)
              : false;
          if (m.kind === "text" || visionImage) {
            void processInboundWithAgent({
              channel,
              conversationId: recorded.conversationId,
            });
          } else if (m.kind === "media") {
            void replyToNonText({
              channel,
              conversationId: recorded.conversationId,
            }).catch((err: unknown) => {
              console.error(
                `[whatsapp-webhook] non-text reply failed for ${m.waMessageId}:`,
                err
              );
            });
          }
        }).catch((err: unknown) => {
          console.error(
            `[whatsapp-webhook] ingest failed for ${m.waMessageId}:`,
            err
          );
        });
      }
    }
    return;
  }

  res.status(405).send("Method Not Allowed");
}

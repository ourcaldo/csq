import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  getContentType,
  normalizeMessageContent,
  proto,
  type WAMessage,
  type WAVersion,
  type WASocket,
} from "@whiskeysockets/baileys";
import { Prisma } from "@prisma/client";
import { pino } from "pino";
import { randomUUID } from "crypto";
import { z } from "zod";
import prisma from "@attcos/core/lib/db";
import { withSystemContext, withTenantContext } from "@attcos/core/lib/tenant-context";
import {
  findOrCreateConversation,
  ingestInboundMessage,
  recordOutboundMessage,
} from "@attcos/core/lib/inbox";
import { processInboundWithAgent } from "@attcos/core/lib/agent-loop";
import { replyToNonText } from "@attcos/core/lib/agent-outbox";
import { isVisionImage } from "@attcos/core/lib/vision";
import { loadDbAuthState, getPnForLid, getLidForPn, storeLidPnMapping } from "@attcos/core/lib/baileys-auth-db";
import { reconcileLidConversation } from "@attcos/core/lib/inbox";
import { acquireSystemLease, releaseSystemLease } from "@attcos/core/lib/system-lock";
import { checkMediaQuota } from "@attcos/core/lib/media-quota";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import { logAction } from "@attcos/core/lib/audit";
import {
  shouldScenarioOwnMessage,
  shouldScenarioOwnNewConversation,
} from "@attcos/core/lib/scenario-interactive";
import type { Channel } from "@prisma/client";
import type {
  BaileysConfig,
  InboundKind,
  ParsedInbound,
  ReplyContext,
  SendImageInput,
  SendDocumentInput,
  SendOptionsInput,
  SendTemplateInput,
  SendTextInput,
  SendTextResult,
  WhatsAppProvider,
} from "@attcos/core/types/whatsapp";

// Baileys bring-your-own-number provider (QR / pair-code login, full parity,
// no template/24h-window restriction). ToS/ban risk: the owner MUST acknowledge
// this at onboarding (FR-WA-011) - the channels API enforces tosAcknowledged
// before a Baileys channel can be enabled.
//
// Socket-driven: inbound arrives via `messages.upsert` events, not HTTP, so
// verifyWebhook/parseInbound are no-ops (the webhook route is Cloud-API-only).
// Auth state persists per channel in the database (BaileysAuth table, see
// src/lib/baileys-auth-db.ts) so the session survives restarts without a
// persistent disk and without re-scanning the QR.
//
// Server-only. Module-level singleton socket map - works under the Docker
// standalone Node deploy target (long-lived process).

const logger = pino({ level: "silent" });

// Owner request 2026-12-14 (plan enforcement audit): the connect route checks
// channelLimit before a row exists, but Baileys channels are created
// DISCONNECTED and only become CONNECTED when the socket opens - so this
// pair-time gate is the authoritative one. Reconnects of an already-CONNECTED
// channel always pass (it counts itself toward the limit).
async function enforceChannelLimit(
  channel: Channel
): Promise<{ ok: true } | { ok: false; tenantId: string; limit: number }> {
  if (channel.status === "CONNECTED") return { ok: true };
  const entitlements = await getTenantEntitlements(channel.tenantId);
  if (entitlements.channelLimit === null) return { ok: true };
  const active = await prisma.channel.count({
    where: {
      tenantId: channel.tenantId,
      status: "CONNECTED",
      id: { not: channel.id },
    },
  });
  if (active < entitlements.channelLimit) return { ok: true };
  await prisma.channel
    .update({ where: { id: channel.id }, data: { status: "DISCONNECTED" } })
    .catch(() => undefined);
  await logAction({
    tenantId: channel.tenantId,
    agentId: null,
    action: "channel.limit_blocked",
    entityType: "Channel",
    entityId: channel.id,
    approvalStatus: "NONE",
    afterValue: { limit: entitlements.channelLimit, active },
  }).catch(() => undefined);
  return { ok: false, tenantId: channel.tenantId, limit: entitlements.channelLimit };
}
// WhatsApp 405-rejects handshakes that declare a stale WA Web version
// (client_too_old; WhiskeySockets/Baileys #2679: on 2026-11-30 22:46 UTC
// WhatsApp raised the floor past the maintainers' 2.3000.1043857760 and every
// handshake - fresh pairing AND session resume - closed with 405 until the
// version was bumped). Resolution order:
//   1. WA_WEB_VERSION env ("2.3000.1054953954") - operator override,
//      no deploy needed (worker env var).
//   2. fetchLatestWaWebVersion: the live revision from WhatsApp's own sw.js,
//      the source that tracks the actual floor (validated in #2679 by
//      multiple deployments, 2026-12-01). Only when isLatest (a failed fetch
//      silently returns the bundled stale constant).
//   3. the pinned known-good constant below, else
//   4. the maintainers' upstream fetch, but ONLY when it is newer than the
//      pin.
// When handshakes 405 again: bump the pin or set the env.
const PINNED_WA_VERSION: WAVersion = [2, 3000, 1054953954];

let cachedWaVersion: WAVersion | null = null;
async function resolveWaVersion(): Promise<WAVersion | undefined> {
  if (cachedWaVersion) return cachedWaVersion;
  const env = process.env.WA_WEB_VERSION;
  let picked: WAVersion | undefined;
  let source = "";
  if (env && /^\d+\.\d+\.\d+$/.test(env)) {
    picked = env.split(".").map(Number) as WAVersion;
    source = "env WA_WEB_VERSION";
  } else {
    picked = PINNED_WA_VERSION;
    source = "pinned known-good";
    try {
      const live = await fetchLatestWaWebVersion({
        signal: AbortSignal.timeout(5_000),
      });
      if (live.isLatest) {
        picked = live.version;
        source = "live sw.js";
      }
    } catch {
      // live fetch unreachable - try the other sources below
    }
    if (source === "pinned known-good") {
      try {
        const { version } = await fetchLatestBaileysVersion({
          signal: AbortSignal.timeout(5_000),
        });
        // Trust upstream only when it moved past the pin; when it lags
        // (the 2026-12-01 incident) the pin is the truth.
        if (version[2] > PINNED_WA_VERSION[2]) {
          picked = version;
          source = "upstream (newer than pin)";
        }
      } catch {
        // upstream unreachable - the pin stands
      }
    }
  }
  cachedWaVersion = picked;
  console.log(`[baileys] WA version ${picked.join(".")} (${source})`);
  return picked;
}

// This process's identity as a WhatsApp-session lease owner. WhatsApp allows
// ONE connection per session: when two service instances (a deploy overlap, a
// replacing instance kept draining by open SSE streams) each hold a socket,
// they 440-conflict-loop and every send is lost. Only the lease holder below
// may connect; peers stand down until the holder's process dies and its lease
// expires.
const instanceToken = randomUUID();
const SOCKET_LEASE_TTL_SECONDS = 45; // heartbeat renews every 20s

function leaseKey(channelId: string): string {
  return `baileys-socket:${channelId}`;
}

type SocketEntry = {
  sock: WASocket;
  qr: string | null;
  open: boolean;
  // Close code from the last connection.update close, surfaced to the connect
  // route so it can tell the owner WHY the QR never appeared.
  closeCode: number | null;
  // Owner-initiated disconnect (Putuskan): this socket's close event must not
  // auto-reconnect. Per-socket flag, so a logout can never suppress the
  // reconnect of a later session (a channel-level Set went stale and did).
  intentional: boolean;
  // A QR was offered on this socket, so a 515 close is the pairing handshake
  // completing (see the restartRequired branch in the close handler).
  qrSeen: boolean;
  // PRD 34: the 8-character phone-number pairing code while a CODE pairing is
  // pending (null in QR mode). Never logged - it is a login secret.
  pairingCode: string | null;
};
const sockets = new Map<string, SocketEntry>();

// Consecutive code-500 (badSession) closes per channel without a successful
// OPEN in between. A deploy shutdown produces exactly one, and the session
// resumes on reconnect; only a session that keeps failing is declared dead.
const badSessionStrikes = new Map<string, number>();

// M9: consecutive close-without-OPEN count per channel, driving the reconnect
// backoff (5s doubling, 5 min cap, with jitter). Reset on OPEN, exactly like
// the 500-strike counter above.
const reconnectAttempts = new Map<string, number>();

// Owner report 2026-12-01: the 20s heartbeat reconnected immediately and
// bypassed the M9 backoff, producing a permanent connect/close storm
// (thousands of 405 handshakes, WhatsApp then refused fresh QR pairings).
// A pending backoff timer is tracked here so the heartbeat leaves the channel
// alone until it fires.
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Consecutive closes without a successful OPEN. When it reaches the cap the
// session is declared dead (channel marked DISCONNECTED, creds cleared, no
// more retries) instead of hammering WhatsApp forever.
const consecutiveCloses = new Map<string, number>();
const MAX_CONSECUTIVE_CLOSES = 10;

const RECONNECT_DELAY_BASE_MS = 5_000;
const RECONNECT_DELAY_CAP_MS = 5 * 60 * 1000;

// Pure delay computation, exported for the close-handling self-check.
// Jitter is 50-100% of the base so a fleet of channels never reconnects in
// lockstep.
export function reconnectDelayMs(attempt: number): number {
  const base = Math.min(
    RECONNECT_DELAY_BASE_MS * 2 ** Math.max(0, attempt - 1),
    RECONNECT_DELAY_CAP_MS
  );
  return Math.round(base * (0.5 + Math.random() / 2));
}

// PRD 27: fetch and store a contact's WhatsApp profile photo (Baileys
// only - Cloud API has no per-recipient photo fetch). Called from the
// worker's inbound path; never blocks ingest - all errors swallowed.
// One fetch per contact ever: skipped when avatarMediaId is already set
// or a previous fetch found no photo (privacy-hidden = terminal state).
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
const avatarFailedPhones = new Set<string>();

export async function fetchContactAvatar(params: {
  channelId: string;
  tenantId: string;
  phone: string;
}): Promise<void> {
  const entry = sockets.get(params.channelId);
  if (!entry?.open) return;
  try {
    const existing = await prisma.contact.findUnique({
      where: { tenantId_phone: { tenantId: params.tenantId, phone: params.phone } },
      select: { avatarMediaId: true },
    });
    if (!existing || existing.avatarMediaId) return;
    if (avatarFailedPhones.has(`${params.tenantId}:${params.phone}`)) return;

    const url = await entry.sock.profilePictureUrl(
      toJid(params.phone),
      "image"
    );
    if (!url) {
      // Photo hidden by privacy or never set: terminal, do not retry-storm.
      avatarFailedPhones.add(`${params.tenantId}:${params.phone}`);
      return;
    }
    // L22: bounded - a hung CDN must not stall the avatar callback.
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      avatarFailedPhones.add(`${params.tenantId}:${params.phone}`);
      return;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > AVATAR_MAX_BYTES) {
      avatarFailedPhones.add(`${params.tenantId}:${params.phone}`);
      return;
    }
    // Plan gate (owner request 2026-12-14): avatars count toward the tenant
    // media quota; skip fetching when the quota is full instead of pushing
    // the tenant further over the limit from an unblockable path.
    const quota = await checkMediaQuota(params.tenantId, bytes.length);
    if (!quota.allowed) {
      avatarFailedPhones.add(`${params.tenantId}:${params.phone}`);
      return;
    }
    const asset = await prisma.mediaAsset.create({
      data: {
        tenantId: params.tenantId,
        mimeType: res.headers.get("content-type")?.split(";")[0] ?? "image/jpeg",
        byteSize: bytes.length,
        data: bytes,
      },
    });
    await prisma.contact.update({
      where: { tenantId_phone: { tenantId: params.tenantId, phone: params.phone } },
      data: { avatarMediaId: asset.id },
    });
    console.log(
      `[baileys:${params.channelId}] avatar stored for ${params.phone}`
    );
  } catch (err: unknown) {
    // Swallow: a photo failure must never block message ingest.
    avatarFailedPhones.add(`${params.tenantId}:${params.phone}`);
    console.error(
      `[baileys:${params.channelId}] avatar fetch failed for ${params.phone}:`,
      err
    );
  }
}

// PRD 15 runtime: per-instance safety cap on concurrent Baileys sockets
// (memory guard; the plan limit is the commercial cap, this is the physical
// one). Env-tunable for bigger workers; 512MB Render instances keep 5.
const MAX_SOCKETS_PER_INSTANCE = Number(process.env.BAILEYS_MAX_SOCKETS ?? 5);

// Normalize a bare number to a WhatsApp JID. JIDs pass through unchanged.
// Indonesian owners type numbers in local form ("0812...", "812...", "+62 812...")
// - appending the domain raw makes "0812...@s.whatsapp.net", a non-existent
// user WhatsApp accepts silently and never delivers (no echo, no error).
// PRD market is Indonesian, so: strip non-digits, "0..." -> "62...", bare
// "8xxxxxxxxxx" (9-12 digits, an Indonesian mobile without prefix) -> "62...".
// Exported for the JID self-check (scripts/self-check-baileys-jid.ts).
export function toJid(number: string): string {
  if (number.includes("@")) return number;
  const digits = number.replace(/\D/g, "");
  let normalized = digits;
  if (normalized.startsWith("0")) {
    normalized = `62${normalized.slice(1)}`;
  } else if (/^8\d{8,11}$/.test(normalized)) {
    normalized = `62${normalized}`;
  }
  return `${normalized}@s.whatsapp.net`;
}

// Bare number from a JID (strip @s.whatsapp.net / @lid).
function fromJid(jid: string | undefined | null): string {
  return (jid ?? "").split("@")[0];
}

// messages.upsert type=append replays chat history (pairing, socket restarts).
// Only messages inside this window are treated as live; older rows are
// history, not new conversations.
const APPEND_RECENCY_MS = 6 * 60 * 60 * 1000;

// Baileys message timestamps are seconds; some sources hand back milliseconds.
function isRecentWaMessage(ts: unknown): boolean {
  const raw = typeof ts === "number" ? ts : ts ? Number(ts) : 0;
  if (!raw || Number.isNaN(raw)) return false;
  const ms = raw > 1e12 ? raw : raw * 1000;
  return Date.now() - ms <= APPEND_RECENCY_MS;
}

// A message the human typed on the paired phone arrives as fromMe=true. An
// echo of a platform send is deduped by waMessageId (already recorded);
// anything else is recorded as human outbound so the conversation panel
// mirrors the phone. No agent reply is triggered for outbound messages.
async function recordPhoneOutbound(
  channel: Channel,
  m: WAMessage,
  eventType: string
): Promise<void> {
  const waMessageId = m.key?.id ?? "";
  if (!waMessageId) return;
  const tenantId = channel.tenantId;
  const alreadyStored = await withTenantContext(tenantId, () =>
    prisma.message.findFirst({
      where: { tenantId, waMessageId },
      select: { id: true },
    })
  );
  if (alreadyStored) return;
  if (eventType === "append" && !isRecentWaMessage(m.messageTimestamp)) return;
  const content = extractContent(m.message);
  if (content.kind === "other" || (!content.body && !content.image)) return;
  const resolved = await resolveInboundIdentity(
    channel.id,
    m.key?.remoteJid ?? "",
    m.key?.remoteJidAlt ?? m.key?.participantAlt ?? null
  );
  if (!resolved) return;
  const receivedAt = new Date();
  const recorded = await withTenantContext(tenantId, async () => {
    const { conversation } = await findOrCreateConversation(
      tenantId,
      channel.id,
      resolved.from
    );
    try {
      await recordOutboundMessage({
        tenantId,
        conversationId: conversation.id,
        senderType: "HUMAN",
        body: content.body || "[media]",
        waMessageId,
        kind: content.kind === "media" ? "MEDIA" : "TEXT",
        createdAt: receivedAt,
      });
    } catch (err) {
      // P2002 = the echo raced the platform send's own record; harmless.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        return false;
      }
      throw err;
    }
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: receivedAt },
    });
    return true;
  });
  if (recorded) {
    console.log(
      `[baileys:${channel.id}] recorded phone-sent outbound to=${resolved.from}`
    );
  }
}

// Audit run-3 hardening (lid.alt-poisoning-family, rejected as a finding):
// remoteJidAlt is derived by Baileys from WhatsApp-server-stamped stanza
// attributes, so no forge path is known - but the code still trusts the
// field blindly. Guardrail: an alt is only usable as a PN identity when it
// is a structurally valid phone JID (digits-only user part, PN domain).
// Anything else is ignored, never stored.
function isPnJid(jid: string): boolean {
  if (!jid.endsWith("@s.whatsapp.net")) return false;
  const user = jid.split("@")[0].split(":")[0];
  return /^[0-9]{7,15}$/.test(user);
}

// Canonical conversation identity for an inbound Baileys chat (one thread per
// customer). Baileys 7 carries the alt JID (the PN when the chat is
// LID-addressed) on the message key - but NOT on every message. When it is
// absent, fall back to the stored LidMapping row so the same person still
// lands on their digits identity instead of splitting into a "<lid>@lid"
// thread. Unknown LID with no mapping: keep the raw LID JID; the thread is
// merged into the digits one by reconcileLidConversation when the mapping
// lands.
export async function resolveInboundIdentity(
  channelId: string,
  remoteJid: string,
  altJid: string | null
): Promise<{
  from: string;
  lidUser: string | null;
  pnUser: string | null;
  lidChanged: boolean;
} | null> {
  if (!remoteJid) return null;
  if (remoteJid.endsWith("@lid")) {
    const lidUser = remoteJid.split("@")[0].split(":")[0];
    // Audit run-3: only a structurally valid PN alt feeds the identity and
    // the mapping store; a malformed alt falls through to the mapping
    // lookup as if it were absent.
    const usableAlt = altJid && isPnJid(altJid) ? altJid : null;
    let pnUser = usableAlt
      ? usableAlt.split("@")[0].split(":")[0]
      : await getPnForLid(channelId, remoteJid).catch(() => null);
    let lidChanged = false;
    if (usableAlt && lidUser && pnUser) {
      // Await: the mapping must exist before the ingest lookup, or a
      // first-message race stores a LID-keyed thread that a later message
      // splits (the 2026-11-22 duplicate-thread incident).
      const stored = await storeLidPnMapping(channelId, lidUser, pnUser);
      lidChanged = stored.changed;
    }
    if (pnUser) {
      return { from: pnUser, lidUser, pnUser, lidChanged };
    }
    return { from: remoteJid, lidUser, pnUser: null, lidChanged };
  }
  if (remoteJid.endsWith("@s.whatsapp.net")) {
    return {
      from: remoteJid.split("@")[0].split(":")[0],
      lidUser: null,
      pnUser: null,
      lidChanged: false,
    };
  }
  return { from: remoteJid, lidUser: null, pnUser: null, lidChanged: false };
}

// @hapi/boom error shape, parsed with Zod at the boundary (no `as` casts).
const boomSchema = z.object({
  output: z.object({ statusCode: z.number() }).optional(),
});
// Exported for the close-handling self-check (scripts/self-check-baileys-close.ts).
export function disconnectCode(err: unknown): number | undefined {
  const parsed = boomSchema.safeParse(err);
  return parsed.success ? parsed.data?.output?.statusCode : undefined;
}

// Fatal closes mean the WhatsApp session is dead server-side (device
// unlinked, account blocked). Reconnecting is pointless, and resuming with
// the saved creds can never produce a QR - the close handler clears creds so
// the next connect starts a fresh QR pairing. 440 (connectionReplaced) is NOT
// fatal and is handled separately in the close handler: another connection
// took over, the creds may still be valid, so we stand down without touching
// them. 500 (badSession / "Stream Errored") is NOT immediately fatal either:
// it fires routinely on process shutdown and socket restarts, and the session
// resumes fine on reconnect. It becomes fatal only after consecutive retries
// (see badSessionIsFatal) so a genuinely corrupt session still falls back to
// a fresh QR instead of reconnect-churning. Everything else (timedOut,
// connectionClosed, connectionLost, restartRequired, ...) is transient:
// auto-reconnect keeps the agent on 24/7.
export function isFatalDisconnect(code: number | null | undefined): boolean {
  return (
    code === DisconnectReason.loggedOut || // 401: device unlinked / logged out
    code === DisconnectReason.forbidden // 403: account blocked
  );
}

// 500 strikes: a deploy-time "Stream Errored (ack)" must reconnect with the
// saved creds, not wipe the pairing. Only this many consecutive 500s without
// a successful OPEN are treated as a corrupt session.
export const BAD_SESSION_MAX_RETRIES = 3;

export function badSessionIsFatal(strikes: number): boolean {
  return strikes >= BAD_SESSION_MAX_RETRIES;
}

// Extract the inbound content from a Baileys message: a display body plus the
// D6 kind. Text (including a media caption) is "text"; media without a
// caption is "media"; anything else is "other", which the caller skips (nothing
// to store). Inbound IMAGES also carry their Baileys metadata (mime + size) so
// the handler can download the bytes and the inbox can render the photo - a
// captioned photo stays kind "text" (the caption still drives the agent turn)
// but now keeps its image too.
// Uses Baileys' OWN utilities (normalizeMessageContent + getContentType), not
// a Zod schema. A Zod z.object().safeParse() on the raw protobufjs message
// object fails because the nested messageContextInfo carries Buffer values
// (messageSecret, recipientKeyHash) and the proto instance isn't a plain
// object Zod can parse - so the text in `conversation`/`extendedTextMessage.text`
// was silently dropped and every inbound was skipped as "empty body". Baileys'
// utilities handle the proto object and ephemeral/view-once wrapping
// correctly. No `as` casts - normalizeMessageContent returns any.
const WHATSAPP_MEDIA_HOST_SUFFIXES = ["whatsapp.net", "fbcdn.net"];

function isAllowedWhatsAppMediaUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return WHATSAPP_MEDIA_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
  } catch {
    return false;
  }
}

function isAllowedDirectPath(raw: string): boolean {
  return raw.startsWith("/") && !raw.includes("..") && !raw.includes("\\") && !raw.includes("://");
}

function isAllowedImageSource(image: { url?: string; directPath?: string }): boolean {
  const hasUrl = typeof image.url === "string" && image.url.length > 0;
  const hasPath = typeof image.directPath === "string" && image.directPath.length > 0;
  if (!hasUrl && !hasPath) return false;
  if (hasUrl && !isAllowedWhatsAppMediaUrl(image.url ?? "")) return false;
  if (hasPath && !isAllowedDirectPath(image.directPath ?? "")) return false;
  return true;
}

async function readStreamCapped(
  stream: AsyncIterable<Buffer | Uint8Array | string> & {
    destroy?: (err?: Error) => void;
  },
  maxBytes: number,
  timeoutMs: number
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const timer = setTimeout(() => {
    stream.destroy?.(new Error("Image download timed out"));
  }, timeoutMs);
  try {
    for await (const chunk of stream) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        stream.destroy?.(new Error("Image exceeds size limit"));
        throw new Error("Image exceeds size limit");
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
  }
}

function extractReplyToWaMessageId(
  message: proto.IMessage | null | undefined
): string | undefined {
  const content = normalizeMessageContent(message);
  if (!content) return undefined;
  const contextInfo =
    content.extendedTextMessage?.contextInfo ??
    content.imageMessage?.contextInfo ??
    content.videoMessage?.contextInfo ??
    content.documentMessage?.contextInfo ??
    content.audioMessage?.contextInfo ??
    content.stickerMessage?.contextInfo;
  return typeof contextInfo?.stanzaId === "string" && contextInfo.stanzaId
    ? contextInfo.stanzaId
    : undefined;
}

// Build the minimal WAMessage Baileys needs for a quoted reply.
function quotedFromReply(
  jid: string,
  replyTo: ReplyContext | undefined
): WAMessage | undefined {
  if (!replyTo) return undefined;
  const quoted: WAMessage = {
    key: {
      remoteJid: jid,
      fromMe: replyTo.fromMe,
      id: replyTo.waMessageId,
    },
    message: { conversation: replyTo.body || "Media" },
  };
  return quoted;
}

function extractContent(
  message: proto.IMessage | null | undefined
): {
  body: string;
  kind: InboundKind;
  image?: {
    mimeType: string;
    fileLength: number;
    url?: string;
    directPath?: string;
  };
  interactive?: { id: string; title: string };
} {
  const content = normalizeMessageContent(message);
  if (!content) return { body: "", kind: "other" };
  // Typed property access on proto.IMessage - no string indexing, no `as`.
  // normalizeMessageContent already unwrapped ephemeral/view-once.
  if (typeof content.conversation === "string") {
    return { body: content.conversation, kind: "text" };
  }
  if (typeof content.extendedTextMessage?.text === "string") {
    return { body: content.extendedTextMessage.text, kind: "text" };
  }
  if (content.listResponseMessage) {
    const id = content.listResponseMessage.singleSelectReply?.selectedRowId ?? "";
    const title = content.listResponseMessage.title ?? id;
    if (id) {
      return {
        body: title,
        kind: "text",
        interactive: { id, title },
      };
    }
  }
  if (content.buttonsResponseMessage) {
    const id = content.buttonsResponseMessage.selectedButtonId ?? "";
    const title = content.buttonsResponseMessage.selectedDisplayText ?? id;
    if (id) {
      return {
        body: title,
        kind: "text",
        interactive: { id, title },
      };
    }
  }
  if (content.templateButtonReplyMessage) {
    const id = content.templateButtonReplyMessage.selectedId ?? "";
    const title = content.templateButtonReplyMessage.selectedDisplayText ?? id;
    if (id) {
      return {
        body: title,
        kind: "text",
        interactive: { id, title },
      };
    }
  }
  if (content.imageMessage) {
    const caption = content.imageMessage.caption;
    const fileLength = Number(content.imageMessage.fileLength ?? 0);
    const url =
      typeof content.imageMessage.url === "string" ? content.imageMessage.url : undefined;
    const directPath =
      typeof content.imageMessage.directPath === "string"
        ? content.imageMessage.directPath
        : undefined;
    return {
      body: typeof caption === "string" ? caption : "",
      kind: typeof caption === "string" && caption.length > 0 ? "text" : "media",
      image: {
        mimeType: content.imageMessage.mimetype ?? "image/jpeg",
        fileLength,
        ...(url ? { url } : {}),
        ...(directPath ? { directPath } : {}),
      },
    };
  }
  const caption =
    content.videoMessage?.caption ?? content.documentMessage?.caption;
  if (typeof caption === "string" && caption.length > 0) {
    return { body: caption, kind: "text" };
  }
  if (content.videoMessage) return { body: "[video]", kind: "media" };
  if (content.documentMessage) return { body: "[document]", kind: "media" };
  if (content.audioMessage) return { body: "[audio]", kind: "media" };
  if (content.stickerMessage) return { body: "[sticker]", kind: "media" };
  return { body: "", kind: "other" };
}

// Start (or reattach) the socket for a Baileys channel. Returns the current QR
// string when login is pending, or null once connected. Called by the channels
// connect route and at boot for already-CONNECTED Baileys channels.
// stealLease: set by the connect route (the owner's explicit action) to take
// the session over from a peer instance that is still draining.
export async function connectBaileysChannel(
  channel: Channel,
  opts?: { stealLease?: boolean; method?: "QR" | "CODE"; pairingNumber?: string }
): Promise<{ qr: string | null; code: string | null; open: boolean; closeCode: number | null }> {
  // Bypass context (PRD 16 SEC-1): the socket runtime owns Channel and
  // BaileysAuth rows across tenants, and the socket's event callbacks capture
  // this context at registration time - so cred saves and status writes made
  // later from connection.update/messages.upsert handlers stay covered.
  // Inbound message handling re-enters the tenant context inside
  // ingestInboundMessage/processInboundWithAgent.
  return withSystemContext(() => connectBaileysChannelInner(channel, opts));
}

async function connectBaileysChannelInner(
  channel: Channel,
  opts?: { stealLease?: boolean; method?: "QR" | "CODE"; pairingNumber?: string }
): Promise<{ qr: string | null; code: string | null; open: boolean; closeCode: number | null }> {
  // A pending backoff timer is superseded by this explicit connect (user or
  // command): cancel it so the timer cannot fire a duplicate socket on top
  // of this one.
  const pending = reconnectTimers.get(channel.id);
  if (pending) {
    clearTimeout(pending);
    reconnectTimers.delete(channel.id);
  }
  // Only one instance may hold the WhatsApp session. A failed acquire means
  // another live instance owns it - connecting a duplicate would 440-conflict
  // and kill both sockets.
  const owns = await acquireSystemLease(
    leaseKey(channel.id),
    instanceToken,
    SOCKET_LEASE_TTL_SECONDS,
    opts?.stealLease ?? false
  );
  if (!owns) {
    console.log(
      `[baileys:${channel.id}] another instance holds the WhatsApp session - standing down`
    );
    return { qr: null, code: null, open: false, closeCode: null };
  }
  const existing = sockets.get(channel.id);
  console.log(
    `[baileys:${channel.id}] connect requested; existing=${!!existing} open=${existing?.open ?? false} qr=${!!existing?.qr}`
  );
  if (existing && existing.open) {
    // Already connected.
    return { qr: null, code: null, open: true, closeCode: null };
  }

  // PRD 15 runtime: per-instance socket safety cap. Each socket costs memory;
  // the plan limit is commercial, this is the physical guard on one worker.
  if (!existing && sockets.size >= MAX_SOCKETS_PER_INSTANCE) {
    console.error(
      `[baileys] socket cap reached (${sockets.size}/${MAX_SOCKETS_PER_INSTANCE}) - refusing channel ${channel.id}`
    );
    return { qr: null, code: null, open: false, closeCode: null };
  }

  // PRD 34: CODE pairing - request the code on this channel's socket. Called
  // once when the socket first becomes pairing-ready, and directly when a
  // later command reuses a live pairing socket (the "regenerate" path: a
  // fresh code invalidates the old one server-side).
  let entry: SocketEntry;
  const pairingNumber = opts?.pairingNumber ?? null;
  const pairingMode = opts?.method === "CODE" && pairingNumber ? "CODE" : null;
  const requestCode = async (sock: WASocket, force = false): Promise<void> => {
    if (!pairingMode || !pairingNumber || sock.authState.creds.registered) return;
    // Once per socket: Baileys keeps firing qr events while pairing, and
    // re-requesting on each refresh rotated the code out from under the user
    // (caught live 2026-12-03). Only the explicit regenerate path forces.
    if (!force && entry.pairingCode) return;
    try {
      entry.pairingCode = await sock.requestPairingCode(pairingNumber);
      console.log(`[baileys:${channel.id}] pairing code issued (CODE method)`);
    } catch (err) {
      // Baileys #2600 class of failure - surface as a failed command, not a
      // worker crash. The code value itself is never logged.
      console.error(`[baileys:${channel.id}] requestPairingCode failed:`, err);
    }
  };

  if (existing) {
    // A socket already exists for this channel (e.g. login pending). Reuse it
    // instead of creating a duplicate - the QR arrives async via
    // connection.update and we wait for it below. A CODE command here is the
    // regenerate path: same socket, fresh code.
    entry = existing;
    if (pairingMode) await requestCode(entry.sock, true);
  } else {
    const { state, saveCreds } = await loadDbAuthState(channel.id);
    // Re-check after the await: a concurrent connect (heartbeat racing the
    // close-handler reconnect) may have registered while we loaded creds -
    // report it instead of creating a second socket with the same session
    // (WhatsApp kills one of the two with 440).
    const raced = sockets.get(channel.id);
    if (raced) {
      return { qr: raced.qr, code: raced.pairingCode, open: raced.open, closeCode: raced.closeCode };
    }
    // PRD 34: creds left over from an abandoned CODE pairing carry a fake
    // `me` (requestPairingCode sets it) - the handshake would log in with it
    // instead of registering. An unregistered session never has a real `me`.
    if (!state.creds.registered) {
      state.creds.me = undefined;
      state.creds.pairingCode = undefined;
    }
    const sock = makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      connectTimeoutMs: 20_000,
      version: await resolveWaVersion(),
      // Keep the WebSocket alive so host proxies (Render's load balancer)
      // don't terminate it as idle - this is what keeps the agent on 24/7
      // instead of dropping after a few minutes.
      keepAliveIntervalMs: 10_000,
      retryRequestDelayMs: 2_000,
      // PRD 34 Part A: a QR (first and every refresh) lives 120s instead of
      // 20s, stretching the pairing window from ~140s to ~10 minutes - the
      // QR ref pool is fixed server-side, only the per-QR lifetime scales.
      // Big accounts take minutes to accept a scan (owner report on Titik
      // Nol: every attempt closed with 408 before pair-success).
      qrTimeout: 120_000,
    });

    entry = {
      sock,
      qr: null,
      open: false,
      closeCode: null,
      intentional: false,
      qrSeen: false,
      pairingCode: null,
    };
    sockets.set(channel.id, entry);

    sock.ev.on("connection.update", async (update) => {
      console.log(
        `[baileys:${channel.id}] connection.update`,
        JSON.stringify({
          connection: update.connection,
          hasQr: !!update.qr,
          lastDisconnect: update.lastDisconnect?.error?.message,
        })
      );
      if (update.qr) {
        entry.qr = update.qr;
        entry.qrSeen = true;
        // Baileys docs: in CODE mode the QR event is the signal the socket
        // is pairing-ready - request the code once, ignore the QR itself.
        void requestCode(sock);
      }
      if (update.connection === "open") {
        entry.open = true;
        entry.qr = null;
        badSessionStrikes.delete(channel.id);
        reconnectAttempts.delete(channel.id);
        consecutiveCloses.delete(channel.id);
        const pending = reconnectTimers.get(channel.id);
        if (pending) {
          clearTimeout(pending);
          reconnectTimers.delete(channel.id);
        }
        console.log(`[baileys:${channel.id}] OPEN - marking channel CONNECTED`);
        // Plan gate (owner request 2026-12-14): Baileys channels are created
        // DISCONNECTED, so the connect-route check never saw them; this
        // socket-open is the real pairing moment. Re-check channelLimit
        // HERE - a tenant over its limit must not gain another CONNECTED
        // channel by scanning a QR. Reconnects of an already-CONNECTED
        // channel always pass (it counts itself in the limit).
        const gate = await enforceChannelLimit(channel);
        if (!gate.ok) {
          console.warn(
            `[baileys:${channel.id}] pairing refused: channel limit ${gate.limit} reached for tenant ${gate.tenantId}`
          );
          try {
            sock.end(new Error("channel_limit_reached"));
          } catch {
            /* best-effort close */
          }
          return;
        }
        // PRD 15: capture the paired number on open. sock.user.id is the
        // logged-in JID ("62812...@s.whatsapp.net"); the bare digits are the
        // channel's display number and provider identity (externalId).
        const paired = sock.user ? sock.user.id.split("@")[0].split(":")[0] : "";
        void prisma.channel
          .update({
            where: { id: channel.id },
            data: {
              status: "CONNECTED",
              ...(paired
                ? { phoneNumber: paired, externalId: paired }
                : {}),
            },
          })
          .catch((err) =>
            console.error(`[baileys:${channel.id}] failed to mark CONNECTED:`, err)
          );
      } else if (update.connection === "close") {
        const code = disconnectCode(update.lastDisconnect?.error);
        console.log(`[baileys:${channel.id}] CLOSE code=${code}`);
        entry.closeCode = code ?? null;
        // Remove the registry entry only if it still belongs to THIS socket.
        // A close event can arrive after a successor socket already
        // registered (heartbeat reconnect, deploy overlap) - deleting the
        // successor made the heartbeat see a live channel as dead, connect a
        // duplicate session, and 440-conflict-loop forever.
        if (sockets.get(channel.id) === entry) {
          sockets.delete(channel.id);
        }
        // Owner-initiated disconnect (Putuskan): don't reconnect or rewrite
        // status - the disconnect API owns both.
        if (entry.intentional) return;
        if (code === DisconnectReason.connectionReplaced) {
          // 440: another connection took over the session (deploy overlap, or
          // a re-link elsewhere). The creds may still be valid for our own
          // successor, so keep them and leave the row alone - stand down and
          // let the survivor, the heartbeat, or the owner reconcile.
          console.log(
            `[baileys:${channel.id}] connection replaced - standing down`
          );
          return;
        }
        // Session dead server-side: mark the row so the dashboard stops
        // claiming "Terhubung", and destroy the saved creds - they can never
        // resume, and as long as they exist Baileys retries the dead session
        // instead of showing a fresh QR.
        const markSessionDead = (): void => {
          console.log(
            `[baileys:${channel.id}] session dead (code=${code}) - marking DISCONNECTED, clearing creds`
          );
          const pending = reconnectTimers.get(channel.id);
          if (pending) {
            clearTimeout(pending);
            reconnectTimers.delete(channel.id);
          }
          consecutiveCloses.delete(channel.id);
          reconnectAttempts.delete(channel.id);
          prisma.channel
            .update({
              where: { id: channel.id },
              data: { status: "DISCONNECTED" },
            })
            .catch((err: unknown) =>
              console.error(
                `[baileys:${channel.id}] failed to mark DISCONNECTED:`,
                err
              )
            );
          prisma.baileysAuth
            .delete({ where: { channelId: channel.id } })
            .catch((err: unknown) =>
              console.error(
                `[baileys:${channel.id}] creds cleanup failed:`,
                err
              )
            );
          // The session is gone - give up the lease so a peer (or this
          // instance's next user-initiated connect) can take over cleanly.
          void releaseSystemLease(leaseKey(channel.id), instanceToken).catch(
            (err: unknown) =>
              console.error(`[baileys:${channel.id}] lease release failed:`, err)
          );
        };

        if (isFatalDisconnect(code)) {
          badSessionStrikes.delete(channel.id);
          markSessionDead();
          return;
        }
        if (
          code === DisconnectReason.restartRequired &&
          (entry.qrSeen || entry.open)
        ) {
          // 515 after a QR scan IS the pairing succeeding: WhatsApp closes the
          // registration socket and expects a reconnect with the new creds
          // (Baileys #2512, #2737). The row is still DISCONNECTED here - OPEN
          // is what marks it CONNECTED - so the M9 status guard below dropped
          // this login and the phone reported "couldn't link device" (owner
          // report 2026-12-01). Reconnect immediately, ignoring the status.
          consecutiveCloses.delete(channel.id);
          reconnectAttempts.delete(channel.id);
          badSessionStrikes.delete(channel.id);
          console.log(
            `[baileys:${channel.id}] restart required (515) - reconnecting to finish the login`
          );
          const timer = setTimeout(() => {
            reconnectTimers.delete(channel.id);
            prisma.channel
              .findUnique({ where: { id: channel.id } })
              .then((fresh) => {
                if (!fresh || fresh.archivedAt !== null) return;
                void connectBaileysChannel(fresh);
              })
              .catch((err: unknown) =>
                console.error(
                  `[baileys:${channel.id}] 515 reconnect failed:`,
                  err
                )
              );
          }, 1_000);
          reconnectTimers.set(channel.id, timer);
          return;
        }
        if (code === DisconnectReason.badSession) {
          // 500 "Stream Errored" fires on every deploy shutdown and usually
          // resumes with the same creds. Only repeated failures without an
          // OPEN in between mean the session is actually corrupt.
          const strikes = (badSessionStrikes.get(channel.id) ?? 0) + 1;
          badSessionStrikes.set(channel.id, strikes);
          if (badSessionIsFatal(strikes)) {
            badSessionStrikes.delete(channel.id);
            markSessionDead();
            return;
          }
          console.log(
            `[baileys:${channel.id}] badSession strike ${strikes}/${BAD_SESSION_MAX_RETRIES} - reconnecting with saved creds`
          );
        }
        // Owner report 2026-12-01: a session that keeps closing without a
        // single OPEN is dead in practice. Cap the retries so the worker
        // stops hammering WhatsApp (the storm also blocks fresh QR pairing)
        // and the dashboard stops claiming "Terhubung".
        const closes = (consecutiveCloses.get(channel.id) ?? 0) + 1;
        consecutiveCloses.set(channel.id, closes);
        if (closes >= MAX_CONSECUTIVE_CLOSES) {
          badSessionStrikes.delete(channel.id);
          markSessionDead();
          return;
        }
        // Reconnect on transient close (and on a badSession retry), but with
        // M9 backoff + jitter: an immediate reconnect on every close spun
        // 408/428/515 connect/close loops hot and burned CPU + DB writes.
        const attempt = (reconnectAttempts.get(channel.id) ?? 0) + 1;
        reconnectAttempts.set(channel.id, attempt);
        const delayMs = reconnectDelayMs(attempt);
        console.log(
          `[baileys:${channel.id}] reconnect attempt ${attempt} in ${delayMs}ms`
        );
        const timer = setTimeout(() => {
          reconnectTimers.delete(channel.id);
          prisma.channel
            .findUnique({ where: { id: channel.id } })
            .then((fresh) => {
              // M9: re-read before reconnecting - a channel disconnected or
              // archived out-of-band must not be resurrected by the close
              // handler.
              if (!fresh) {
                reconnectAttempts.delete(channel.id);
                return;
              }
              if (fresh.status !== "CONNECTED" || fresh.archivedAt !== null) {
                console.log(
                  `[baileys:${channel.id}] reconnect skipped - channel no longer CONNECTED`
                );
                reconnectAttempts.delete(channel.id);
                return;
              }
              void connectBaileysChannel(fresh);
            })
            .catch((err: unknown) =>
              console.error(`[baileys:${channel.id}] reconnect failed:`, err)
            );
        }, delayMs);
        reconnectTimers.set(channel.id, timer);
      }
    });

    sock.ev.on("creds.update", saveCreds);

    // Real delivery failures surface here, ASYNC, after sendMessage already
    // resolved: WhatsApp rejects a send with status ERROR and a stub reason
    // (e.g. "463") in messages.update (WhiskeySockets/Baileys#2653). Without
    // this listener a silently undelivered send is indistinguishable from a
    // delivered one.
    sock.ev.on("messages.update", (updates) => {
      for (const u of updates) {
        const stubs = u.update?.messageStubParameters;
        if (
          u.update?.status === proto.WebMessageInfo.Status.ERROR ||
          (stubs && stubs.length > 0)
        ) {
          console.log(
            `[baileys:${channel.id}] delivery failure id=${u.key.id} to=${u.key.remoteJid} status=${u.update?.status} stubs=${JSON.stringify(stubs ?? [])}`
          );
        }
      }
    });

    sock.ev.on("messages.upsert", async (event) => {
      console.log(
        `[baileys:${channel.id}] messages.upsert type=${event.type} count=${event.messages?.length ?? 0}`
      );
      // notify = live delivery; append = history sync. Append matters too:
      // messages that arrived while the socket was restarting (code 515
      // loops, deploys) reach us only as append - dropping the type dropped
      // customer messages entirely (owner report 2026-11-26). Recency is
      // enforced per message so a fresh QR pair never replays whole chats.
      if (event.type !== "notify" && event.type !== "append") return;
      for (const m of event.messages) {
        // Skip group/broadcast/newsletter messages - the CS agent handles
        // 1:1 customer chats only, not groups the number joined.
        const jid = m.key.remoteJid ?? "";
        if (
          jid.endsWith("@g.us") ||
          jid.endsWith("@broadcast") ||
          jid.endsWith("@newsletter")
        ) {
          continue;
        }
        // Own outgoing messages: the echo of a send the platform already
        // recorded (dedupe by waMessageId), OR a message a human typed on
        // the paired phone. The latter must appear in the panel (owner
        // report 2026-11-26: phone-sent messages never showed up), so
        // record them as human outbound - no agent reply is triggered.
        if (m.key.fromMe) {
          try {
            await recordPhoneOutbound(channel, m, event.type);
          } catch (err) {
            console.error(
              `[baileys:${channel.id}] phone-outbound record failed for ${m.key.id ?? ""}:`,
              err
            );
          }
          continue;
        }
        // History sync: only ingest messages that are genuinely recent;
        // anything older than the cutoff is chat history, not a live lead.
        if (event.type === "append" && !isRecentWaMessage(m.messageTimestamp)) {
          continue;
        }
        const content = extractContent(m.message);
        const body = content.body;
        const kind = content.kind;
        console.log(
          `[baileys:${channel.id}] inbound from=${fromJid(m.key.remoteJid)} type=${getContentType(normalizeMessageContent(m.message)) ?? "?"} kind=${kind} body=${JSON.stringify(body).slice(0, 80)}`
        );
        // Skip only truly empty payloads. Images with no caption have an
        // empty body but still carry a photo worth storing/rendering.
        if (kind === "other" || (!body && !content.image)) {
          console.log(`[baileys:${channel.id}] skip empty body`);
          continue;
        }
        // Resolve the canonical identity BEFORE the async ingest below:
        // LID-chats may need a mapping lookup, and the whole loop body must
        // stay in order (the await below is what closes the first-message
        // split-thread race).
        const resolved = await resolveInboundIdentity(
          channel.id,
          m.key.remoteJid ?? "",
          m.key.remoteJidAlt ?? m.key.participantAlt ?? null
        );
        if (!resolved) continue;
        const { from } = resolved;
        if (resolved.lidChanged && resolved.lidUser && resolved.pnUser) {
          void reconcileLidConversation({
            tenantId: channel.tenantId,
            channelId: channel.id,
            lidUser: resolved.lidUser,
            pnUser: resolved.pnUser,
          }).catch((err: unknown) =>
            console.error(
              `[baileys:${channel.id}] lid reconciliation failed for ${resolved.lidUser}:`,
              err
            )
          );
        }
        const tenantId = channel.tenantId;
        const replyToWaMessageId = extractReplyToWaMessageId(m.message);
        void (async () => {
          // Inbound image: download the bytes (bounded - 10 MB cap, best
          // effort; on failure the message still ingests with the
          // "[image]" placeholder) so the inbox renders the photo.
          let media: { bytes: Buffer; mimeType: string } | undefined;
          if (content.image) {
            const maxBytes = 10 * 1024 * 1024;
            if (content.image.fileLength > maxBytes) {
              console.log(
                `[baileys:${channel.id}] inbound image over 10 MB - stored as placeholder`
              );
            } else if (!isAllowedImageSource(content.image)) {
              console.log(
                `[baileys:${channel.id}] inbound image source rejected by media host policy`
              );
            } else {
              try {
                const stream = await downloadMediaMessage(m, "stream", {});
                const bytes = await readStreamCapped(stream, maxBytes, 30_000);
                if (bytes.length > 0) {
                  media = { bytes, mimeType: content.image.mimeType };
                }
              } catch (err) {
                console.error(
                  `[baileys:${channel.id}] inbound image download failed:`,
                  err
                );
              }
            }
          }
          const recorded = await ingestInboundMessage({
            channelId: channel.id,
            tenantId,
            from,
            body,
            kind,
            waMessageId: m.key.id ?? "",
            receivedAt: new Date(),
            // Cap the customer-controlled pushName (audit run-1,
            // webhook.profile-name-prompt-injection: same unbounded-store
            // hazard as the Cloud API profile name).
            customerName: m.pushName ? m.pushName.slice(0, 200) : undefined,
            ...(replyToWaMessageId ? { replyToWaMessageId } : {}),
            ...(media ? { media } : {}),
            ...(content.interactive ? { interactive: content.interactive } : {}),
          });
          // Redelivery of a waMessageId we already stored: no second turn.
          if (recorded.duplicate) return;
          // A Menu scenario owns the reply (new conversation or per-message).
          if (
            kind === "text" &&
            !content.interactive &&
            (recorded.created
              ? await shouldScenarioOwnNewConversation(tenantId, channel.id)
              : await shouldScenarioOwnMessage(tenantId, channel.id))
          ) {
            return;
          }
          // PRD 27: backfill the contact's WhatsApp profile photo on their
          // first inbound (fire-and-forget; no-op when already stored).
          void fetchContactAvatar({
            channelId: channel.id,
            tenantId,
            phone: from,
          });
          // Reload the channel so the agent loop sees fresh status/agentId.
          const fresh = await prisma.channel.findUnique({ where: { id: channel.id } });
          if (!fresh) return;
          // D6 + vision (PRD 03 amendment 2026-11-12): real text and stored
          // images drive the LLM (the model reads the photo); all other
          // media gets one debounced courtesy reply.
          const visionImage =
            kind === "media" && media
              ? isVisionImage(media.mimeType, media.bytes.length)
              : false;
          if (kind === "text" || visionImage) {
            void processInboundWithAgent({
              channel: fresh,
              conversationId: recorded.conversationId,
            });
          } else if (kind === "media") {
            void replyToNonText({
              channel: fresh,
              conversationId: recorded.conversationId,
            }).catch((err: unknown) => {
              console.error(
                `[baileys:${channel.id}] non-text reply failed for ${m.key.id ?? ""}:`,
                err
              );
            });
          }
        })().catch((err: unknown) => {
          console.error(
            `[baileys:${channel.id}] ingest failed for ${m.key.id ?? ""}:`,
            err
          );
        });
      }
    });
  }

  // The QR (or pairing code) arrives asynchronously via connection.update;
  // wait briefly so the FIRST connect call returns it instead of null (which
  // forced a second click). Give up after 15s and return whatever we have. If
  // the socket died while waiting (the close handler removes it from the map),
  // stop early - polling a dead entry for the full 15s just delayed the
  // caller's error.
  const deadline = Date.now() + 15_000;
  while (
    !entry.qr &&
    !entry.pairingCode &&
    !entry.open &&
    Date.now() < deadline
  ) {
    if (sockets.get(channel.id) !== entry) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  return {
    qr: entry.qr,
    code: entry.pairingCode,
    open: entry.open,
    closeCode: entry.closeCode,
  };
}

// Read the live state of a Baileys channel's socket (current QR / pairing
// code + open flag) without starting a new socket. Used by the GET
// /channels/[id]/qr route so the Saluran page can display the *current* QR
// (Baileys rotates it) or pairing code and detect completion. Returns nulls
// when no socket is running (e.g. after a process restart) - the caller
// should re-connect.
export function getBaileysState(
  channelId: string
): { qr: string | null; code: string | null; open: boolean } {
  const entry = sockets.get(channelId);
  return {
    qr: entry?.qr ?? null,
    code: entry?.pairingCode ?? null,
    open: entry?.open ?? false,
  };
}

// Live socket check for cross-process send routing (Phase 7): the worker is
// the only process where this returns true.
export function hasBaileysSocket(channelId: string): boolean {
  const entry = sockets.get(channelId);
  return !!entry && entry.open;
}

// At boot, reconnect every already-CONNECTED Baileys channel (session keys
// persist in the BaileysAuth table, so no re-scan unless logged out). Called
// from the scheduler start.
export async function startBaileysChannels(): Promise<void> {
  // Cross-tenant boot scan: bypass context (PRD 16 SEC-1). connectBaileysChannel
  // enters its own context.
  const channels = await withSystemContext(async () =>
    prisma.channel.findMany({
      where: { provider: "BAILEYS", status: "CONNECTED", archivedAt: null },
    })
  );
  for (const c of channels) {
    void connectBaileysChannel(c).catch((err: unknown) =>
      console.error(`[baileys:${c.id}] boot reconnect failed:`, err)
    );
  }
}

// Heartbeat: a host proxy (e.g. Render's load balancer) can terminate the
// long-lived WebSocket to WhatsApp's servers minutes after it opens, and the
// raw close sometimes doesn't surface as a connection.update event - so the
// auto-reconnect in the close handler never fires and the socket stays dead
// (inbound messages silently drop). Poll every 20s: for each CONNECTED
// Baileys channel, reconnect if the socket entry is missing or stuck (not
// open, no pending QR). On the production VPS (direct connection) this is a
// harmless no-op once stable.
let heartbeat: ReturnType<typeof setInterval> | null = null;
export function startBaileysHeartbeat(): void {
  if (heartbeat) return;
  heartbeat = setInterval(async () => {
    const channels = await withSystemContext(async () =>
      prisma.channel.findMany({
        where: { provider: "BAILEYS", status: "CONNECTED", archivedAt: null },
      })
    );
    for (const c of channels) {
      // Renew the session lease; a non-holder stands down entirely (its peer
      // instance owns the socket - reconnecting would 440-conflict both).
      const owns = await acquireSystemLease(
        leaseKey(c.id),
        instanceToken,
        SOCKET_LEASE_TTL_SECONDS
      );
      if (!owns) {
        console.log(
          `[baileys:${c.id}] another instance holds the WhatsApp session - standing down`
        );
        continue;
      }
      const entry = sockets.get(c.id);
      // A backoff timer is pending: the close handler already scheduled the
      // next attempt. Forcing a connect here bypassed the backoff and created
      // the 2026-12-01 reconnect storm.
      if (reconnectTimers.has(c.id)) continue;
      if (!entry || (!entry.open && !entry.qr)) {
        console.log(`[baileys:${c.id}] heartbeat: socket dead, reconnecting`);
        void connectBaileysChannel(c).catch((err: unknown) =>
          console.error(`[baileys:${c.id}] heartbeat reconnect failed:`, err)
        );
      }
    }
  }, 20_000);
}

// Stop and forget a channel's socket (used by disconnect).
// Disconnect (Putuskan): logs out the linked device on WhatsApp's side
// (sock.logout() - the paired device is auto-removed from the owner's
// phone), tears down the socket, and deletes the saved creds so reconnect
// requires a fresh QR. This is a FULL disconnect, not just pausing the
// socket.
export async function disconnectBaileysChannel(channelId: string): Promise<void> {
  // Stop any scheduled reconnect and forget the failure counters - the owner
  // ended this session; nothing may resurrect it.
  const pending = reconnectTimers.get(channelId);
  if (pending) {
    clearTimeout(pending);
    reconnectTimers.delete(channelId);
  }
  consecutiveCloses.delete(channelId);
  reconnectAttempts.delete(channelId);
  const entry = sockets.get(channelId);
  if (entry) {
    // Flag THIS socket so its close event doesn't trigger auto-reconnect.
    entry.intentional = true;
    try {
      await entry.sock.logout();
    } catch {
      // ignore - socket may already be closed
    }
    sockets.delete(channelId);
  }
  // Destroy the saved creds so reconnect requires a fresh QR scan.
  await withSystemContext(async () => {
    await prisma.baileysAuth.delete({ where: { channelId } }).catch(() => undefined);
  });
  // Owner ended the session - release the lease immediately.
  await releaseSystemLease(leaseKey(channelId), instanceToken).catch(() => undefined);
}

// Graceful worker shutdown (SIGTERM: a deploy is replacing this process).
// Ends every socket WITHOUT logout - the saved creds stay valid, so the next
// worker reconnects without a QR re-scan. `intentional` keeps each socket's
// close handler from auto-reconnecting or rewriting channel status while the
// process exits.
export async function shutdownBaileysChannels(): Promise<void> {
  for (const timer of reconnectTimers.values()) clearTimeout(timer);
  reconnectTimers.clear();
  for (const [channelId, entry] of sockets) {
    entry.intentional = true;
    try {
      entry.sock.end(new Error("worker shutdown"));
    } catch {
      // socket may already be closed
    }
    sockets.delete(channelId);
    // L12: release the session lease on shutdown so the replacement worker
    // takes over immediately instead of waiting out the 45s lease TTL (which
    // stalled every channel on each deploy).
    await releaseSystemLease(leaseKey(channelId), instanceToken).catch(
      (err: unknown) =>
        console.error(`[baileys:${channelId}] lease release failed:`, err)
    );
  }
}

// Pure send-destination rewrite (self-check covered). Baileys 7 rule
// (WhiskeySockets/Baileys#2205, wiki "JIDs"): reply in the SAME JID form the
// chat is addressed with - lid -> lid, pn -> pn. A cross-form send (pn JID
// into a LID-addressed chat) renders as "Menunggu pesan ini" on the
// recipient. So: a LID destination passes through untouched, and a phone
// destination upgrades to its LID when a mapping exists.
export function resolveSendJid(jid: string, lid: string | null): string {
  if (jid.endsWith("@lid")) return jid;
  if (lid) return `${lid}@lid`;
  return jid;
}

export class BaileysProvider implements WhatsAppProvider {
  private readonly channelId: string;

  constructor(channelId: string, _config: BaileysConfig) {
    this.channelId = channelId;
  }

  // Resolve the send destination. Baileys 7 wire rule: reply in the JID
  // form the chat is addressed with. A LID JID passes through (lid -> lid);
  // a phone-number destination upgrades to its LID when the mapping exists
  // (pn -> lid), because a pn-form send into a LID chat renders as
  // "Menunggu pesan ini". No mapping: keep the phone JID.
  private async destination(to: string): Promise<string> {
    const jid = toJid(to);
    if (jid.endsWith("@lid")) return jid;
    const pnUser = jid.split("@")[0].split(":")[0];
    const lid = await getLidForPn(this.channelId, pnUser).catch(() => null);
    const resolved = resolveSendJid(jid, lid);
    if (resolved !== jid) {
      console.log(
        `[baileys:${this.channelId}] pn ${jid} -> lid ${resolved}`
      );
    }
    return resolved;
  }

  // Baileys has no public HTTP webhook to verify.
  verifyWebhook(_mode: string | undefined, _verifyToken: string | undefined): boolean {
    return false;
  }

  // Inbound is socket-driven, not HTTP; the webhook path is never used.
  parseInbound(_payload: unknown): ParsedInbound[] {
    return [];
  }

  async sendText(input: SendTextInput): Promise<SendTextResult> {
    const entry = sockets.get(this.channelId);
    if (!entry || !entry.open) {
      throw new Error(
        `Baileys channel ${this.channelId} is not connected. Scan the QR via /api/dashboard/channels/connect first.`
      );
    }
    // Log the resolved JID: a send to a non-existent user is silently dropped
    // by WhatsApp (no echo, no error) - the destination is the only clue.
    const jid = await this.destination(input.to);
    console.log(`[baileys:${this.channelId}] sendText to=${jid}`);
    const quoted = quotedFromReply(jid, input.replyTo);
    const sent = await entry.sock.sendMessage(
      jid,
      { text: input.body },
      quoted ? { quoted } : undefined
    );
    // Zod-parse the returned key.id (no `as` casts on the send result).
    const sentKeySchema = z.object({ key: z.object({ id: z.string() }).optional() });
    const parsed = sentKeySchema.safeParse(sent);
    return { waMessageId: parsed.success ? parsed.data.key?.id : undefined };
  }

  // Image send for campaign bursts: Baileys sends the bytes in-process (no
  // window restriction on this provider).
  async sendImage(input: SendImageInput): Promise<SendTextResult> {
    const entry = sockets.get(this.channelId);
    if (!entry || !entry.open) {
      throw new Error(
        `Baileys channel ${this.channelId} is not connected. Scan the QR via /api/dashboard/channels/connect first.`
      );
    }
    if (!input.bytes) {
      throw new Error("Baileys image send requires the image bytes.");
    }
    const jid = await this.destination(input.to);
    console.log(`[baileys:${this.channelId}] sendImage to=${jid}`);
    const quoted = quotedFromReply(jid, input.replyTo);
    const sent = await entry.sock.sendMessage(
      jid,
      {
        image: input.bytes,
        mimetype: input.mimeType,
        ...(input.caption ? { caption: input.caption } : {}),
      },
      quoted ? { quoted } : undefined
    );
    const sentKeySchema = z.object({ key: z.object({ id: z.string() }).optional() });
    const parsed = sentKeySchema.safeParse(sent);
    return { waMessageId: parsed.success ? parsed.data.key?.id : undefined };
  }

  // Document send (PRD 24 amendment 2026-11-18): Baileys sends the bytes
  // in-process; `fileName` is the name the customer sees on the bubble.
  async sendDocument(input: SendDocumentInput): Promise<SendTextResult> {
    const entry = sockets.get(this.channelId);
    if (!entry || !entry.open) {
      throw new Error(
        `Baileys channel ${this.channelId} is not connected. Scan the QR via /api/dashboard/channels/connect first.`
      );
    }
    if (!input.bytes) {
      throw new Error("Baileys document send requires the document bytes.");
    }
    const jid = await this.destination(input.to);
    console.log(`[baileys:${this.channelId}] sendDocument to=${jid}`);
    const quoted = quotedFromReply(jid, input.replyTo);
    const sent = await entry.sock.sendMessage(
      jid,
      {
        document: input.bytes,
        mimetype: input.mimeType ?? "application/octet-stream",
        fileName: input.filename,
        ...(input.caption ? { caption: input.caption } : {}),
      },
      quoted ? { quoted } : undefined
    );
    const sentKeySchema = z.object({ key: z.object({ id: z.string() }).optional() });
    const parsed = sentKeySchema.safeParse(sent);
    return { waMessageId: parsed.success ? parsed.data.key?.id : undefined };
  }

  // Baileys has no 24h/template restriction, so a "template" send is just a
  // free-form text message using the template name as the body. This keeps the
  // agent-outbox path provider-agnostic: callers can always call sendTemplate
  // without a Cloud-API-specific approved template existing.
  async sendTemplate(input: SendTemplateInput): Promise<SendTextResult> {
    return this.sendText({ to: input.to, body: input.templateName });
  }

  // Baileys has no interactive list message. Render the same choices as a
  // numbered text menu; the scenario engine accepts the number or label reply.
  async sendOptions(input: SendOptionsInput): Promise<SendTextResult> {
    const body = [
      input.body,
      "",
      ...input.options.map((o, i) => `${i + 1}. ${o.label}`),
      "",
      `Balas dengan angka pilihan.`,
    ].join("\n");
    return this.sendText({ to: input.to, body });
  }
}

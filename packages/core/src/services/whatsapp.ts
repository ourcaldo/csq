import type {
  CloudApiConfig,
  MetaMessageTemplate,
  ParsedInbound,
  ParsedStatus,
  SendDocumentInput,
  SendImageInput,
  SendOptionsInput,
  SendTemplateInput,
  SendTextInput,
  SendTextResult,
  WhatsAppProvider,
  InboundKind,
} from "@attcos/core/types/whatsapp";
import {
  messageSchema,
  metaMessageTemplateListSchema,
  sendTextResponseSchema,
  webhookPayloadSchema,
} from "@attcos/core/types/whatsapp";
import { recordWebhookDiag } from "@attcos/core/lib/webhook-diagnostics";
import crypto from "crypto";
import { z } from "zod";
import type { z as zType } from "zod";

// WhatsApp Cloud API (official) provider - ToS-safe default.
// Graph API version is pinned (memory: v25.0); one service module per
// integration (CLAUDE.md). All fetch calls are server-side; the bearer token
// comes from Channel.config and never reaches the client bundle.

const GRAPH_API_VERSION = "v25.0";

// D6: which non-text payload types are "media" (customer content we should
// acknowledge) vs "other" (reactions/system noise that needs no reply).
const MEDIA_TYPES = new Set(["image", "video", "document", "audio", "sticker"]);

// Classify one Cloud API message into a display body + a kind. A media caption
// IS text and is treated as such. Inbound IMAGES additionally carry their Meta
// media reference so the webhook can download the bytes; with the bytes the
// inbox renders the photo and the body stays just the caption ("" when none).
// Everything non-text keeps the "[type]" placeholder body so the inbox shows
// what arrived.
function classifyMessage(
  msg: zType.infer<typeof messageSchema>
): {
  body: string;
  kind: InboundKind;
  media?: { externalId: string; mimeType: string };
  interactive?: { id: string; title: string };
} {
  if (typeof msg.text?.body === "string") {
    return { body: msg.text.body, kind: "text" };
  }
  const interactiveReply =
    msg.interactive?.list_reply ?? msg.interactive?.button_reply ?? null;
  if (interactiveReply) {
    return {
      body: interactiveReply.title,
      kind: "text",
      interactive: { id: interactiveReply.id, title: interactiveReply.title },
    };
  }
  if (msg.type === "button" && msg.button) {
    return {
      body: msg.button.text,
      kind: "text",
      interactive: {
        id: msg.button.payload ?? msg.button.text,
        title: msg.button.text,
      },
    };
  }
  const imageCaption = msg.image?.caption;
  if (msg.image?.id || imageCaption) {
    const caption = imageCaption ?? "";
    return {
      body: caption,
      kind: caption.length > 0 ? "text" : "media",
      ...(msg.image?.id
        ? {
            media: {
              externalId: msg.image.id,
              mimeType: msg.image.mime_type ?? "image/jpeg",
            },
          }
        : {}),
    };
  }
  const caption = msg.video?.caption ?? msg.document?.caption;
  if (typeof caption === "string" && caption.length > 0) {
    return { body: caption, kind: "text" };
  }
  return {
    body: `[${msg.type}]`,
    kind: MEDIA_TYPES.has(msg.type) ? "media" : "other",
  };
}

// Parse a Cloud API webhook payload into normalized inbound messages.
// Exported standalone so the webhook route can parse without constructing a
// provider (parsing needs no secrets). Invalid payloads → [] (caller returns
// 200 to Meta regardless, per the 5s timeout contract).
export function parseCloudApiInbound(payload: unknown): ParsedInbound[] {
  const parsed = webhookPayloadSchema.safeParse(payload);
  if (!parsed.success) return [];
  const out: ParsedInbound[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      const value = change.value;
      if (!value.messages) continue;
      const contacts = value.contacts ?? [];
      for (const msg of value.messages) {
        const contact = contacts.find((c) => c.wa_id === msg.from);
        const { body, kind, media, interactive } = classifyMessage(msg);
        // L11: an unparseable timestamp used to become NaN, throw on create,
        // and silently drop the message - fall back to now() and leave a
        // webhook-diag entry instead.
        const tsMs = Number.parseInt(msg.timestamp, 10) * 1000;
        if (!Number.isFinite(tsMs)) {
          recordWebhookDiag({
            at: new Date().toISOString(),
            kind: "BAD_TIMESTAMP",
            phoneId: value.metadata.phone_number_id,
            waMessageId: msg.id,
          });
        }
        out.push({
          phoneNumberId: value.metadata.phone_number_id,
          from: msg.from,
          body,
          kind,
          waMessageId: msg.id,
          timestamp: Number.isFinite(tsMs) ? new Date(tsMs) : new Date(),
          customerName: contact?.profile?.name,
          ...(msg.context?.id ? { replyToWaMessageId: msg.context.id } : {}),
          ...(media ? { media } : {}),
          ...(interactive ? { interactive } : {}),
        });
      }
    }
  }
  return out;
}

// Parse Cloud API delivery receipts (value.statuses). Failed receipts carry
// Meta error details (e.g. 131026 undeliverable, 131042 payment issue) that
// the webhook uses to mark the outbox row FAILED with a visible reason.
export function parseCloudApiStatuses(payload: unknown): ParsedStatus[] {
  const parsed = webhookPayloadSchema.safeParse(payload);
  if (!parsed.success) return [];
  const out: ParsedStatus[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      const value = change.value;
      if (!value.statuses) continue;
      for (const st of value.statuses) {
        const tsMs = Number.parseInt(st.timestamp, 10) * 1000;
        const firstError = st.errors?.[0];
        const parts: string[] = [];
        if (firstError) {
          const headline = firstError.title || firstError.message;
          if (headline) {
            parts.push(firstError.code ? `(#${firstError.code}) ${headline}` : headline);
          }
          if (firstError.error_data?.details) {
            parts.push(firstError.error_data.details);
          }
        }
        out.push({
          phoneNumberId: value.metadata.phone_number_id,
          waMessageId: st.id,
          status: st.status,
          recipientId: st.recipient_id,
          timestamp: Number.isFinite(tsMs) ? new Date(tsMs) : new Date(),
          ...(parts.length ? { error: parts.join(": ").slice(0, 500) } : {}),
        });
      }
    }
  }
  return out;
}

// Download one inbound media asset from Meta: GET /{media-id} returns a
// temporary URL, then GET the URL (both with the channel's token) for the
// bytes. Bounded: 10 MB cap and a 30s timeout - a failure means the inbox
// falls back to the "[image]" placeholder, never a lost message.
const INBOUND_MEDIA_MAX_BYTES = 10 * 1024 * 1024;

// M6: reject a declared content-length over the cap before reading, and
// abort the stream once it crosses the cap - never buffer unbounded bytes.
async function readCappedBody(res: Response, cap: number): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) return Buffer.alloc(0);
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return Buffer.alloc(0);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function downloadCloudMedia(
  token: string,
  externalId: string,
  fallbackMime: string
): Promise<{ bytes: Buffer; mimeType: string } | null> {
  try {
    const metaRes = await fetch(
      `https://graph.facebook.com/${GRAPH_API_VERSION}/${externalId}`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }
    );
    if (!metaRes.ok) return null;
    const metaJson: unknown = await metaRes.json();
    const urlSchema = z.object({ url: z.string() });
    const parsed = urlSchema.safeParse(metaJson);
    if (!parsed.success) return null;

    const binRes = await fetch(parsed.data.url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!binRes.ok) return null;
    const bytes = await readCappedBody(binRes, INBOUND_MEDIA_MAX_BYTES);
    if (bytes.length === 0) return null;
    const contentType = binRes.headers.get("content-type");
    const mimeType =
      contentType && contentType.startsWith("image/") ? contentType : fallbackMime;
    return { bytes, mimeType };
  } catch {
    // Transient download failure: the message still ingests with the
    // placeholder body; the photo is lost for this message only.
    return null;
  }
}

// Fetch every message template owned by one WABA (Messaging account).
// Pagination follows paging.cursors.after; a hard page cap prevents an
// unbounded loop if Meta ever returns a repeating cursor.
const TEMPLATE_SYNC_MAX_PAGES = 100;

export async function listCloudApiTemplates(
  config: CloudApiConfig,
  wabaId: string
): Promise<MetaMessageTemplate[]> {
  const out: MetaMessageTemplate[] = [];
  let after: string | undefined;
  for (let page = 0; page < TEMPLATE_SYNC_MAX_PAGES; page++) {
    const url = new URL(
      `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}/message_templates`
    );
    url.searchParams.set(
      "fields",
      "id,name,language,status,category,components,rejected_reason,quality_score,last_updated_time"
    );
    url.searchParams.set("limit", "100");
    if (after) url.searchParams.set("after", after);

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error("Tidak dapat menghubungi Meta untuk mengambil template.");
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Gagal mengambil template Meta (${res.status}): ${text.slice(0, 300)}`);
    }
    const json: unknown = await res.json();
    const parsed = metaMessageTemplateListSchema.safeParse(json);
    if (!parsed.success) {
      throw new Error("Respon daftar template Meta tidak dikenal.");
    }
    out.push(...parsed.data.data);
    const nextAfter = parsed.data.paging?.cursors?.after;
    if (!parsed.data.paging?.next || !nextAfter) return out;
    after = nextAfter;
  }
  throw new Error("Terlalu banyak halaman template Meta untuk disinkronkan.");
}

function metaGraphErrorDetail(json: unknown, fallback: string): string {
  const errSchema = z.object({
    error: z.object({
      message: z.string().optional(),
      error_user_msg: z.string().optional(),
    }),
  });
  const parsedErr = errSchema.safeParse(json);
  return parsedErr.success
    ? parsedErr.data.error.error_user_msg || parsedErr.data.error.message || fallback
    : fallback;
}

// Create one body-only template on a WABA. Meta reviews it asynchronously
// (status PENDING until approved/rejected); the caller refreshes via sync.
export async function createCloudApiTemplate(
  config: CloudApiConfig,
  wabaId: string,
  input: { name: string; language: string; category: string; body: string }
): Promise<{ id: string; status: string | null; category: string | null }> {
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}/message_templates`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: input.name,
        language: input.language,
        category: input.category,
        components: [{ type: "BODY", text: input.body }],
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Tidak dapat menghubungi Meta untuk membuat template.");
  }
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = metaGraphErrorDetail(json, "Gagal membuat template.");
    throw new Error(`Meta menolak template (${res.status}): ${detail.slice(0, 300)}`);
  }
  const okSchema = z.object({
    id: z.string().min(1),
    status: z.string().optional(),
    category: z.string().optional(),
  });
  const parsed = okSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error("Respon Meta untuk pembuatan template tidak dikenal.");
  }
  return {
    id: parsed.data.id,
    status: parsed.data.status ?? null,
    category: parsed.data.category ?? null,
  };
}

// Edit a template by ID. Meta replaces all components with the payload, so the
// caller must send every component it wants to keep. Only APPROVED, REJECTED,
// or PAUSED templates are editable; approved templates have Meta rate limits.
export async function updateCloudApiTemplate(
  config: CloudApiConfig,
  templateId: string,
  input: { components: Record<string, unknown>[] }
): Promise<void> {
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(templateId)}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ components: input.components }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Tidak dapat menghubungi Meta untuk mengubah template.");
  }
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = metaGraphErrorDetail(json, "Gagal mengubah template.");
    throw new Error(`Meta menolak perubahan template (${res.status}): ${detail.slice(0, 300)}`);
  }
  const parsed = z.object({ success: z.boolean().optional() }).safeParse(json);
  if (!parsed.success || parsed.data.success === false) {
    throw new Error("Respon Meta untuk perubahan template tidak dikenal.");
  }
}

// Delete one template by ID on its WABA. Meta requires both hsm_id and name;
// deleting by name alone would remove every language variant of that name.
export async function deleteCloudApiTemplate(
  config: CloudApiConfig,
  wabaId: string,
  input: { id: string; name: string }
): Promise<void> {
  const url = new URL(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}/message_templates`
  );
  url.searchParams.set("hsm_id", input.id);
  url.searchParams.set("name", input.name);
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Tidak dapat menghubungi Meta untuk menghapus template.");
  }
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = metaGraphErrorDetail(json, "Gagal menghapus template.");
    throw new Error(`Meta menolak penghapusan template (${res.status}): ${detail.slice(0, 300)}`);
  }
  const parsed = z.object({ success: z.boolean().optional() }).safeParse(json);
  if (!parsed.success || parsed.data.success === false) {
    throw new Error("Respon Meta untuk penghapusan template tidak dikenal.");
  }
}

// Embedded Signup (Facebook Login for Business) server-to-server onboarding.
// The browser returns a one-time code plus the WABA and phone number IDs; this
// exchanges the code for the customer's business token and completes the Tech
// Provider steps: verify the number belongs to the WABA, subscribe the app to
// the WABA's webhooks, and register the number with the tenant's 6-digit PIN.
export type EmbeddedSignupOnboardInput = {
  appId: string;
  appSecret: string;
  code: string;
  wabaId: string;
  phoneNumberId: string;
  // Optional existing two-step PIN. When omitted a random 6-digit PIN is
  // generated and stored by the caller so the tenant never has to type one.
  pin?: string;
};

export type EmbeddedSignupOnboardResult = {
  token: string;
  displayNumber: string;
  wabaId: string;
  phoneNumberId: string;
  pin: string;
};

export type EmbeddedSignupStage =
  | "token_exchange"
  | "phone_lookup"
  | "webhook_subscribe"
  | "phone_register";

export class EmbeddedSignupError extends Error {
  stage: EmbeddedSignupStage;
  retryable: boolean;

  constructor(stage: EmbeddedSignupStage, message: string, retryable = false) {
    super(message);
    this.name = "EmbeddedSignupError";
    this.stage = stage;
    this.retryable = retryable;
  }
}

const graphErrorSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    error_user_msg: z.string().optional(),
  }),
});

function metaErrorMessage(json: unknown, fallback: string): string {
  const parsed = graphErrorSchema.safeParse(json);
  if (!parsed.success) return fallback;
  return parsed.data.error.error_user_msg || parsed.data.error.message || fallback;
}

async function graphJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

const GRAPH_RETRY_ATTEMPTS = 3;
const GRAPH_RETRY_BASE_MS = 200;

function isTransientGraphStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function waitBeforeRetry(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, GRAPH_RETRY_BASE_MS * attempt));
}

// Post-exchange Graph calls use the already-issued business token, so a
// transient 5xx/429/network failure can be retried with the same PIN. The
// token exchange itself is never retried: the code is one-time.
async function graphCall(
  url: string,
  init: RequestInit,
  options: {
    stage: EmbeddedSignupStage;
    unreachableMessage: string;
    retryTransient: boolean;
  }
): Promise<{ res: Response; json: unknown }> {
  const attempts = options.retryTransient ? GRAPH_RETRY_ATTEMPTS : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      if (attempt < attempts) {
        await waitBeforeRetry(attempt);
        continue;
      }
      throw new EmbeddedSignupError(
        options.stage,
        options.unreachableMessage,
        options.retryTransient
      );
    }
    const json = await graphJson(res);
    if (res.ok) return { res, json };
    if (
      options.retryTransient &&
      isTransientGraphStatus(res.status) &&
      attempt < attempts
    ) {
      await waitBeforeRetry(attempt);
      continue;
    }
    return { res, json };
  }
  throw new EmbeddedSignupError(
    options.stage,
    options.unreachableMessage,
    options.retryTransient
  );
}

export async function onboardEmbeddedSignup(
  input: EmbeddedSignupOnboardInput
): Promise<EmbeddedSignupOnboardResult> {
  const tokenUrl = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/oauth/access_token`);
  tokenUrl.searchParams.set("client_id", input.appId);
  tokenUrl.searchParams.set("client_secret", input.appSecret);
  tokenUrl.searchParams.set("code", input.code);
  const tokenCall = await graphCall(
    tokenUrl.toString(),
    { method: "GET" },
    {
      stage: "token_exchange",
      unreachableMessage: "Tidak dapat menghubungi Meta untuk menukar kode Embedded Signup.",
      retryTransient: false,
    }
  );
  if (!tokenCall.res.ok) {
    throw new EmbeddedSignupError(
      "token_exchange",
      `Penukaran kode Embedded Signup gagal (${tokenCall.res.status}): ${metaErrorMessage(
        tokenCall.json,
        "Kode tidak valid atau kedaluwarsa."
      )}`,
      false
    );
  }
  const tokenParsed = z
    .object({ access_token: z.string().min(1) })
    .safeParse(tokenCall.json);
  if (!tokenParsed.success) {
    throw new EmbeddedSignupError(
      "token_exchange",
      "Respon token Meta tidak dikenal.",
      false
    );
  }
  const token = tokenParsed.data.access_token;
  const pin =
    input.pin ?? crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");

  const phonesUrl = new URL(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(input.wabaId)}/phone_numbers`
  );
  phonesUrl.searchParams.set("fields", "id,display_phone_number");
  phonesUrl.searchParams.set("limit", "100");
  const phonesCall = await graphCall(
    phonesUrl.toString(),
    { headers: { Authorization: `Bearer ${token}` } },
    {
      stage: "phone_lookup",
      unreachableMessage: "Tidak dapat menghubungi Meta untuk memeriksa nomor WhatsApp.",
      retryTransient: true,
    }
  );
  if (!phonesCall.res.ok) {
    throw new EmbeddedSignupError(
      "phone_lookup",
      `Verifikasi nomor Meta gagal (${phonesCall.res.status}): ${metaErrorMessage(
        phonesCall.json,
        "WABA tidak dapat dibaca."
      )}`,
      isTransientGraphStatus(phonesCall.res.status)
    );
  }
  const phonesParsed = z
    .object({
      data: z.array(
        z.object({
          id: z.string().min(1),
          display_phone_number: z.string().optional(),
        })
      ),
    })
    .safeParse(phonesCall.json);
  if (!phonesParsed.success) {
    throw new EmbeddedSignupError(
      "phone_lookup",
      "Respon daftar nomor Meta tidak dikenal.",
      false
    );
  }
  const phone = phonesParsed.data.data.find((p) => p.id === input.phoneNumberId);
  if (!phone) {
    throw new EmbeddedSignupError(
      "phone_lookup",
      "Nomor WhatsApp tidak ditemukan di WABA hasil Embedded Signup.",
      false
    );
  }

  const subscribeCall = await graphCall(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(input.wabaId)}/subscribed_apps`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    },
    {
      stage: "webhook_subscribe",
      unreachableMessage: "Tidak dapat menghubungi Meta untuk berlangganan webhook.",
      retryTransient: true,
    }
  );
  if (!subscribeCall.res.ok) {
    throw new EmbeddedSignupError(
      "webhook_subscribe",
      `Gagal berlangganan webhook Meta (${subscribeCall.res.status}): ${metaErrorMessage(
        subscribeCall.json,
        "Langganan webhook ditolak."
      )}`,
      isTransientGraphStatus(subscribeCall.res.status)
    );
  }
  const subscribeParsed = z
    .object({ success: z.boolean().optional() })
    .safeParse(subscribeCall.json);
  if (subscribeParsed.success && subscribeParsed.data.success === false) {
    throw new EmbeddedSignupError(
      "webhook_subscribe",
      "Meta menolak langganan webhook untuk WABA ini.",
      false
    );
  }

  const registerCall = await graphCall(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(input.phoneNumberId)}/register`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ messaging_product: "whatsapp", pin }),
    },
    {
      stage: "phone_register",
      unreachableMessage: "Tidak dapat menghubungi Meta untuk mendaftarkan nomor WhatsApp.",
      retryTransient: true,
    }
  );
  if (!registerCall.res.ok) {
    throw new EmbeddedSignupError(
      "phone_register",
      `Registrasi nomor Meta gagal (${registerCall.res.status}): ${metaErrorMessage(
        registerCall.json,
        "Nomor gagal didaftarkan."
      )}`,
      isTransientGraphStatus(registerCall.res.status)
    );
  }

  return {
    token,
    displayNumber: phone.display_phone_number ?? "",
    wabaId: input.wabaId,
    phoneNumberId: input.phoneNumberId,
    pin,
  };
}

export class CloudApiProvider implements WhatsAppProvider {
  private readonly config: CloudApiConfig;

  constructor(config: CloudApiConfig) {
    this.config = config;
  }

  parseInbound(payload: unknown): ParsedInbound[] {
    return parseCloudApiInbound(payload);
  }

  // Outbound text. The caller (agent-outbox) enforces the 24h customer-service
  // window for free-form text; outside the window it must use sendTemplate.
  async sendText(input: SendTextInput): Promise<SendTextResult> {
    const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${this.config.phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: input.to,
        type: "text",
        text: { preview_url: false, body: input.body },
        ...(input.replyTo
          ? { context: { message_id: input.replyTo.waMessageId } }
          : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      // 429/rate-limit and other failures are logged by the caller; we do not
      // auto-retry (avoid spamming the customer).
      throw new Error(`WhatsApp Cloud API send failed (${res.status}): ${text}`);
    }
    const json: unknown = await res.json();
    const data = sendTextResponseSchema.parse(json);
    return { waMessageId: data.messages[0].id };
  }

  // Image send for campaign bursts (plan section 3.2.1): Meta fetches the
  // public link server-side and caches it ~10 minutes, so a blast to many
  // recipients fetches the asset once.
  async sendImage(input: SendImageInput): Promise<SendTextResult> {
    const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${this.config.phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: input.to,
        type: "image",
        image: {
          link: input.link,
          ...(input.caption ? { caption: input.caption } : {}),
        },
        ...(input.replyTo
          ? { context: { message_id: input.replyTo.waMessageId } }
          : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`WhatsApp Cloud API image send failed (${res.status}): ${text}`);
    }
    const json: unknown = await res.json();
    const data = sendTextResponseSchema.parse(json);
    return { waMessageId: data.messages[0].id };
  }

  // Document send (PRD 24 amendment 2026-11-18): Meta fetches the public
  // link server-side, same caching behavior as images. `filename` is what the
  // customer sees on the bubble; `caption` rides as document text.
  async sendDocument(input: SendDocumentInput): Promise<SendTextResult> {
    const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${this.config.phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: input.to,
        type: "document",
        document: {
          link: input.link,
          filename: input.filename,
          ...(input.caption ? { caption: input.caption } : {}),
        },
        ...(input.replyTo
          ? { context: { message_id: input.replyTo.waMessageId } }
          : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`WhatsApp Cloud API document send failed (${res.status}): ${text}`);
    }
    const json: unknown = await res.json();
    const data = sendTextResponseSchema.parse(json);
    return { waMessageId: data.messages[0].id };
  }

  // Outbound template - required by Cloud API to reach a customer outside the
  // 24h customer-service window. The template must be pre-approved in Meta's
  // Business Manager; its name + language come from SendTemplateInput (caller
  // supplies env-configured names). Components are omitted (body-only templates).
  async sendTemplate(input: SendTemplateInput): Promise<SendTextResult> {
    const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${this.config.phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: input.to,
        type: "template",
        template: {
          name: input.templateName,
          language: { code: input.languageCode ?? "id" },
        },
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `WhatsApp Cloud API template send failed (${res.status}): ${text}`
      );
    }
    const json: unknown = await res.json();
    const data = sendTextResponseSchema.parse(json);
    return { waMessageId: data.messages[0].id };
  }

  // Interactive list message: body text + a "Pilih" button that opens up to
  // 10 rows. Only valid inside the 24h customer-service window; callers enforce
  // that before invoking. Rows carry stable ids that come back in the webhook
  // as interactive.list_reply.id.
  async sendOptions(input: SendOptionsInput): Promise<SendTextResult> {
    const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${this.config.phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: input.to,
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: input.body },
          action: {
            button: input.buttonLabel,
            sections: [
              {
                title: "Pilihan",
                rows: input.options.map((o) => ({ id: o.id, title: o.label })),
              },
            ],
          },
        },
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `WhatsApp Cloud API interactive list send failed (${res.status}): ${text}`
      );
    }
    const json: unknown = await res.json();
    const data = sendTextResponseSchema.parse(json);
    return { waMessageId: data.messages[0].id };
  }
}

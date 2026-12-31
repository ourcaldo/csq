import { z } from "zod";

// ─────────────────────────── Channel config ───────────────────────────
// Provider-specific bits of `Channel.config` (Prisma Json). The factory in
// src/lib/whatsapp-provider.ts parses these with Zod - no `as` narrowing.

// Cloud API (official). Tokens live server-side only; never leak to client.
// `token` + `phoneNumberId` are required to send. The webhook verify token
// is NOT here: it lives on the Tenant row (tenant-own-WABA, PRD 15 amendment
// 2026-11-24). `appSecret` (the tenant's Meta app secret) is stored per
// channel - required to verify inbound webhook HMAC.
export const cloudApiConfigSchema = z.object({
  phoneNumberId: z.string().min(1),
  token: z.string().min(1),
  appSecret: z.string().optional(),
  businessAccountId: z.string().optional(),
  // Channels onboarded through Embedded Signup use the platform Meta app, so
  // their webhook HMAC secret comes from META_APP_SECRET on the API service.
  embeddedSignup: z.boolean().optional(),
  // Auto-generated 6-digit two-step verification PIN for Embedded Signup
  // channels; kept server-side with the rest of Channel.config.
  registrationPin: z.string().regex(/^\d{6}$/).optional(),
});
export type CloudApiConfig = z.infer<typeof cloudApiConfigSchema>;

// Baileys (bring your own number). Auth state persists per channel in the
// database (BaileysAuth table, see src/lib/baileys-auth-db.ts), so nothing
// secret is stored in `config`. `tosAcknowledged` is the ToS/ban-risk gate the
// channels API enforces before enabling a Baileys channel (FR-WA-011).
export const baileysConfigSchema = z.object({
  tosAcknowledged: z.boolean().optional(),
});
export type BaileysConfig = z.infer<typeof baileysConfigSchema>;

// ─────────────────────────── Webhook payload (Cloud API) ───────────────────────────
// Envelope: { object, entry:[{ id, changes:[{ field, value }] }] }. Inbound
// text messages and status updates share `value`. We validate shape only;
// untrusted content (message bodies) is stored verbatim and treated as
// prompt-injection surface downstream.

const metadataSchema = z.object({
  phone_number_id: z.string(),
  display_phone_number: z.string().optional(),
});

const contactSchema = z.object({
  wa_id: z.string(),
  // Bounded (audit run-1): Meta payload fields are untrusted content - no
  // unbounded strings into storage.
  profile: z.object({ name: z.string().max(200) }).optional(),
});

// `type` is a string (text/image/audio/...). Only `text` carries a body;
// image/video/document may carry a `caption` (which IS text). Other types are
// recorded as placeholders so the conversation stays traceable, and are
// classified as MEDIA or OTHER so they never reach the LLM (D6).
export const messageSchema = z.object({
  type: z.string().max(32),
  id: z.string().max(200),
  from: z.string().max(32),
  timestamp: z.string().max(20),
  context: z.object({ id: z.string().max(200) }).optional(),
  text: z.object({ body: z.string().max(4096) }).optional(),
  image: z
    .object({
      caption: z.string().optional(),
      // The Meta media id + mime - present on inbound image messages; the
      // webhook downloads the bytes with it.
      id: z.string().optional(),
      mime_type: z.string().optional(),
    })
    .optional(),
  video: z.object({ caption: z.string().optional() }).optional(),
  document: z.object({ caption: z.string().optional() }).optional(),
  // Replies to interactive list/button messages and approved template
  // quick-reply buttons. Stored as a normal inbound bubble with the visible
  // title, while the stable payload id drives scenario menu routing.
  interactive: z
    .object({
      type: z.string().max(32).optional(),
      button_reply: z
        .object({ id: z.string().max(200), title: z.string().max(200) })
        .optional(),
      list_reply: z
        .object({
          id: z.string().max(200),
          title: z.string().max(200),
          description: z.string().max(200).optional(),
        })
        .optional(),
    })
    .optional(),
  button: z
    .object({ text: z.string().max(200), payload: z.string().max(200).optional() })
    .optional(),
});

const statusErrorSchema = z.object({
  code: z.number().optional(),
  title: z.string().optional(),
  message: z.string().optional(),
  error_data: z.object({ details: z.string().optional() }).optional(),
});

const statusSchema = z.object({
  id: z.string(),
  status: z.string(),
  recipient_id: z.string(),
  timestamp: z.string(),
  errors: z.array(statusErrorSchema).optional(),
});

const valueSchema = z.object({
  messaging_product: z.string().optional(),
  metadata: metadataSchema,
  contacts: z.array(contactSchema).optional(),
  messages: z.array(messageSchema).optional(),
  statuses: z.array(statusSchema).optional(),
});

const changeSchema = z.object({
  field: z.string(),
  value: valueSchema,
});

const entrySchema = z.object({
  id: z.string(),
  changes: z.array(changeSchema),
});

export const webhookPayloadSchema = z.object({
  object: z.string(),
  entry: z.array(entrySchema),
});
export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;

// ─────────────────────────── Normalized inbound ───────────────────────────
// What the provider returns from parsing a webhook. channelId/tenantId are
// resolved by the webhook route AFTER locating the channel by phone_number_id,
// so the parsed form carries `phoneNumberId` instead.
//
// kind (D6): how the content arrived. TEXT = a real text body (including a
// media caption) and is the only kind that may trigger an agent turn.
// MEDIA = image/video/document/audio/sticker without a caption - stored for
// the inbox as "[image]" and answered by one debounced courtesy message.
// OTHER = reactions, unsupported types, system events - stored, no reply.

export type InboundKind = "text" | "media" | "other";

export type ParsedInbound = {
  phoneNumberId: string;
  from: string;
  body: string;
  kind: InboundKind;
  waMessageId: string;
  timestamp: Date;
  customerName?: string;
  // WhatsApp id of the message this inbound is quoting, when present.
  replyToWaMessageId?: string;
  // Present on inbound image messages: the Meta media id + mime. The webhook
  // downloads the bytes (downloadCloudMedia) and attaches them to the
  // InboundMessage before ingest, so the inbox can render the photo.
  media?: { externalId: string; mimeType: string };
  // Interactive list/button or template quick-reply selection: stable payload
  // id plus the visible title shown in the inbox.
  interactive?: { id: string; title: string };
};

// Cloud API delivery receipt (value.statuses): Meta only accepts a send
// synchronously; final delivery/failure arrives asynchronously via webhook.
export type ParsedStatus = {
  phoneNumberId: string;
  waMessageId: string;
  status: string;
  recipientId: string;
  timestamp: Date;
  error?: string;
};

// Full inbound record used by the inbox ingest path (SDD §4.8 InboundMessage).

export type InboundMessage = {
  channelId: string;
  tenantId: string;
  from: string;
  body: string;
  kind: InboundKind;
  waMessageId: string;
  receivedAt: Date;
  customerName?: string;
  replyToWaMessageId?: string;
  // Inbound image bytes (downloaded by the provider/webhook layer). Ingest
  // stores them as a MediaAsset and links Message.mediaId so the inbox
  // renders the photo; without them a caption-less image falls back to the
  // "[image]" placeholder.
  media?: { bytes: Buffer; mimeType: string };
  interactive?: { id: string; title: string };
};

// ─────────────────────────── Outbound send ───────────────────────────

// Quoted message metadata needed by both providers: Cloud API only needs the
// WhatsApp message id; Baileys also needs direction and body to build the
// quoted WAMessage context.
export type ReplyContext = {
  waMessageId: string;
  fromMe: boolean;
  body: string;
};

export const sendTextSchema = z.object({
  to: z.string().min(1),
  body: z.string().min(1).max(4096),
});
export type SendTextInput = z.infer<typeof sendTextSchema> & {
  replyTo?: ReplyContext;
};

export type SendTextResult = { waMessageId?: string };

// Image send (campaign bursts, feature plan 2026-11-01, section 3.2.1).
// Cloud API sends the public `link` (Meta fetches it, caching for ~10 min, so
// a blast reuses one fetch); Baileys needs the actual `bytes` in-process.
// The engine passes both, so neither provider hits the other's requirement.
export type SendImageInput = {
  to: string;
  link: string;
  bytes?: Buffer;
  mimeType?: string;
  // Optional caption shown under the image. Callers use it when a single
  // image carries the campaign text (one bubble instead of two).
  caption?: string;
  replyTo?: ReplyContext;
};

// Document send (PRD 24 amendment 2026-11-18): same shape as images plus a
// `filename` - the name the customer sees in the chat bubble. Cloud API sends
// the public `link`; Baileys needs the actual `bytes` in-process.
export type SendDocumentInput = {
  to: string;
  link: string;
  bytes?: Buffer;
  mimeType?: string;
  filename: string;
  caption?: string;
  replyTo?: ReplyContext;
};

// Meta's response to POST /messages: { messaging_product, contacts[], messages[{id}] }.
export const sendTextResponseSchema = z.object({
  messages: z.array(z.object({ id: z.string() })).min(1),
});

// ─────────────────────────── Meta message templates (sync) ───────────────────────────
// Shape of one node returned by GET /{waba-id}/message_templates. Only the
// fields the dashboard needs are validated; components stay as raw objects
// (body extraction happens in lib/message-templates.ts).
export const metaMessageTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  language: z.string().min(1),
  status: z.string().min(1),
  category: z.string().optional(),
  components: z.array(z.record(z.unknown())).default([]),
  rejected_reason: z.string().optional(),
  quality_score: z.unknown().optional(),
  last_updated_time: z.string().optional(),
});
export type MetaMessageTemplate = z.infer<typeof metaMessageTemplateSchema>;

export const metaMessageTemplateListSchema = z.object({
  data: z.array(metaMessageTemplateSchema),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});

// ─────────────────────────── Template send (G7) ───────────────────────────
// Cloud API requires an approved template to message a customer outside the
// 24h customer-service window. Templates are pre-approved in the Meta Business
// Manager; their names are configured via env (WHATSAPP_APPROVAL_TEMPLATE, …).
// `components` is optional - simple body-only templates need none. Baileys
// has no 24h restriction, so its `sendTemplate` delegates to free-form text.
export const sendTemplateSchema = z.object({
  to: z.string().min(1),
  templateName: z.string().min(1),
  languageCode: z.string().min(1).max(8).optional(),
});
export type SendTemplateInput = z.infer<typeof sendTemplateSchema>;

// Interactive list message (Cloud API). Used by the scenario Menu node inside
// the 24h customer-service window. Meta list limits: body 1024 chars, button
// label 20 chars, row title 24 chars, max 10 rows. Baileys has no interactive
// list API, so its provider renders the same choices as numbered text.
export const sendOptionSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(24),
});
export type SendOption = z.infer<typeof sendOptionSchema>;

export const sendOptionsSchema = z.object({
  to: z.string().min(1),
  body: z.string().min(1).max(1024),
  buttonLabel: z.string().min(1).max(20),
  options: z.array(sendOptionSchema).min(1).max(10),
});
export type SendOptionsInput = z.infer<typeof sendOptionsSchema>;

// ─────────────────────────── Provider interface ───────────────────────────
// Both Cloud API and Baileys implement this so the inbox/agent layer is
// provider-agnostic. The owner picks the provider at onboarding; the factory
// (src/lib/whatsapp-provider.ts) is the single switch point.
//
// Baileys has no public HTTP webhook (inbound arrives via socket events), so
// its `parseInbound` returns [] - that is a Cloud-API-only entry point.
// `sendText` is common to both.

export interface WhatsAppProvider {
  parseInbound(payload: unknown): ParsedInbound[];
  sendText(input: SendTextInput): Promise<SendTextResult>;
  sendImage(input: SendImageInput): Promise<SendTextResult>;
  sendDocument(input: SendDocumentInput): Promise<SendTextResult>;
  sendTemplate(input: SendTemplateInput): Promise<SendTextResult>;
  sendOptions(input: SendOptionsInput): Promise<SendTextResult>;
}

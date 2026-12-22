import type { NextApiRequest, NextApiResponse } from "next";
import type { Channel } from "@prisma/client";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { canManageChannel } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext, withSystemContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import {
  cloudApiConfigSchema,
  baileysConfigSchema,
  type CloudApiConfig,
  type BaileysConfig,
} from "@attcos/core/types/whatsapp";
import { isFatalDisconnect } from "@attcos/core/services/baileys";
import { createChannelCommand, awaitChannelCommand } from "@attcos/core/lib/channel-commands";
import { normalizePhone } from "@attcos/core/lib/contacts";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import { syncMetaTemplates } from "@attcos/core/lib/message-templates";
import {
  EmbeddedSignupError,
  onboardEmbeddedSignup,
} from "@attcos/core/services/whatsapp";

// Connect a WhatsApp channel (PRD 15, multi-channel). Each call connects ONE
// channel: reconfiguring an existing channel (channelId given) keeps its
// identity; without channelId a NEW channel row is created. Baileys is gated
// on tosAcknowledged (ToS/ban risk, FR-WA-011) - enforced HERE in the backend,
// not just the UI. For Baileys, starts the socket and returns the QR to scan;
// for Cloud API, the Graph API verifies the phone number ID before anything
// is stored, so a wrong ID fails here instead of at first webhook.

const embeddedSignupSchema = z.object({
  code: z.string().min(1),
  wabaId: z.string().min(1),
  phoneNumberId: z.string().min(1),
  pin: z.string().regex(/^\d{6}$/, "PIN harus 6 digit angka.").optional(),
});

const connectSchema = z.object({
  provider: z.enum(["CLOUD_API", "BAILEYS"]),
  channelId: z.string().uuid().optional(),
  label: z.string().min(1).max(60),
  agentId: z.string().uuid().optional(),
  config: z.unknown().optional(),
  // Meta Embedded Signup (Facebook Login for Business) result from the browser.
  embeddedSignup: embeddedSignupSchema.optional(),
  // PRD 34: Baileys pairing method. QR is the default; CODE asks the worker
  // for a phone-number pairing code (needs the number being linked).
  method: z.enum(["QR", "CODE"]).optional(),
  pairingNumber: z.string().min(8).max(25).optional(),
});

export type ConnectResult = {
  channelId: string;
  provider: string;
  status: string;
  qr: string | null;
  code: string | null;
  label: string;
  phoneNumber: string | null;
  wabaId: string | null;
  externalId: string | null;
  agentId: string | null;
};

function hasEmbeddedSignupConfig(config: unknown): boolean {
  const parsed = cloudApiConfigSchema.safeParse(config);
  return parsed.success && parsed.data.embeddedSignup === true;
}

function connectResultFromChannel(
  channel: Channel,
  statusOverride?: string
): ConnectResult {
  return {
    channelId: channel.id,
    provider: channel.provider,
    status: statusOverride ?? channel.status,
    qr: null,
    code: null,
    label: channel.label,
    phoneNumber: channel.phoneNumber,
    wabaId: channel.wabaId,
    externalId: channel.externalId,
    agentId: channel.agentId,
  };
}

// Verify a Cloud API phone number ID against the Graph API and fetch the
// display number + WABA (PRD 15 connect flow). Throws a plain Error with a
// user-facing Indonesian message on failure.
async function verifyPhoneNumberId(
  phoneNumberId: string,
  token: string
): Promise<{ displayNumber: string; wabaId: string | null }> {
  let res: Response;
  try {
    res = await fetch(
      `https://graph.facebook.com/v25.0/${phoneNumberId}?fields=display_phone_number,quality_rating`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }
    );
  } catch {
    throw new Error("Tidak dapat menghubungi Meta. Coba lagi sebentar.");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // Surface Meta's own error (wrong ID, bad token, or the registered-
    // number cap) - never fail silently (PRD 15 limits).
    throw new Error(`Verifikasi Meta gagal (${res.status}): ${text.slice(0, 300)}`);
  }
  const json: unknown = await res.json();
  const parsed = z
    .object({
      display_phone_number: z.string().optional(),
      // The phone number's parent WABA comes back on the id-with-fields call.
      id: z.string(),
    })
    .safeParse(json);
  if (!parsed.success) {
    throw new Error("Respon Meta tidak dikenal. Periksa Phone Number ID dan token.");
  }
  return {
    displayNumber: parsed.data.display_phone_number ?? "",
    wabaId: null,
  };
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ConnectResult>>
) {
  if (req.method !== "POST") {
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }

  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  // PRD 29: adding a channel needs saluran.tambah, reconfiguring an
  // existing one saluran.ubah - refined per case after the body parses.
  if (
    !requirePermission(session, "saluran.tambah") &&
    !requirePermission(session, "saluran.ubah")
  ) {
    return respondError(res, "PERMISSION_DENIED", "Tidak punya izin mengelola saluran.");
  }
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const parsed = connectSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", parsed.error.message);
    }
    const { provider, channelId, label, agentId } = parsed.data;
    // Audit run-4 (connect-kelola-overscope): a KELOLA-only caller (no
    // saluran.ubah) reaches this branch for the branch QR-scan scenario -
    // that is RE-PAIRING, not reconfiguration. Everything below restricts
    // their writes to the pairing config; label, agent binding, provider
    // switch, and Cloud API credential swaps keep requiring saluran.ubah.
    let rePairOnly = false;
    if (channelId && !requirePermission(session, "saluran.ubah")) {
      const chan = await prisma.channel.findFirst({ where: { id: channelId, tenantId } });
      if (!chan || !(await canManageChannel(session, chan.id))) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya izin mengubah saluran.");
      }
      rePairOnly = true;
      if (provider !== chan.provider) {
        return respondError(
          res,
          "PERMISSION_DENIED",
          "Perubahan provider membutuhkan izin saluran.ubah."
        );
      }
      if (provider === "CLOUD_API") {
        return respondError(
          res,
          "PERMISSION_DENIED",
          "Konfigurasi Cloud API membutuhkan izin saluran.ubah."
        );
      }
    }
    if (!channelId && !requirePermission(session, "saluran.tambah")) {
      return respondError(res, "PERMISSION_DENIED", "Tidak punya izin menambah saluran.");
    }
    // Audit run-4 (connect-agentid-tenant): the agent binding is a
    // cross-entity reference - verify the agent belongs to this tenant
    // before writing it (mirrors channels/[id].ts PATCH).
    if (agentId) {
      const agent = await prisma.agent.findFirst({
        where: { id: agentId, tenantId },
        select: { id: true },
      });
      if (!agent) {
        return respondError(res, "VALIDATION_ERROR", "Agent tidak ditemukan dalam tenant ini.");
      }
    }

    // Existing row only when reconfiguring that specific channel.
    const existing = channelId
      ? await prisma.channel.findFirst({ where: { id: channelId, tenantId } })
      : null;
    if (channelId && !existing) {
      return respondError(res, "NOT_FOUND", "Channel tidak ditemukan.");
    }

    // Embedded Signup retry safety: a lost response followed by a retry must
    // return the already-connected same-tenant channel instead of trying to
    // register the number again or claiming it belongs to another workspace.
    const esInput = parsed.data.embeddedSignup;
    if (provider === "CLOUD_API" && esInput) {
      const earlyDupe = await withSystemContext(async () =>
        prisma.channel.findFirst({
          where: { provider: "CLOUD_API", externalId: esInput.phoneNumberId },
        })
      );
      if (earlyDupe && earlyDupe.id !== existing?.id) {
        if (
          earlyDupe.tenantId === tenantId &&
          earlyDupe.status === "CONNECTED" &&
          !earlyDupe.archivedAt &&
          hasEmbeddedSignupConfig(earlyDupe.config)
        ) {
          return res.status(200).json(apiOk(connectResultFromChannel(earlyDupe)));
        }
        return respondError(
          res,
          "VALIDATION_ERROR",
          earlyDupe.tenantId === tenantId
            ? "Nomor WhatsApp ini sudah terdaftar di workspace ini."
            : "Nomor WhatsApp ini sudah terhubung ke workspace lain."
        );
      }
    }

    // Plan channel limit (PRD 14/15): only CONNECTED channels count.
    // Reconfiguring an already-connected channel is always allowed.
    const alreadyConnected = existing?.status === "CONNECTED";
    if (!alreadyConnected) {
      const entitlements = await getTenantEntitlements(tenantId);
      if (entitlements.channelLimit !== null) {
        const active = await prisma.channel.count({
          where: { tenantId, status: "CONNECTED" },
        });
        if (active >= entitlements.channelLimit) {
          return respondError(
            res,
            "PERMISSION_DENIED",
            `Paket ${entitlements.planName ?? "tenant"} hanya mendukung ${entitlements.channelLimit} saluran aktif.`
          );
        }
      }
    }

    if (parsed.data.embeddedSignup && provider !== "CLOUD_API") {
      return respondError(res, "VALIDATION_ERROR", "Embedded Signup hanya untuk Cloud API.");
    }

    let config: CloudApiConfig | BaileysConfig;
    let status: "CONNECTED" | "DISCONNECTED";
    // Identity columns written on connect (PRD 15 data model).
    let phoneNumber: string | null = null;
    let externalId: string | null = null;
    let wabaId: string | null = null;
    if (provider === "CLOUD_API") {
      const es = parsed.data.embeddedSignup;
      if (es) {
        const appId = process.env.META_APP_ID?.trim();
        const appSecret = process.env.META_APP_SECRET?.trim();
        if (!appId || !appSecret) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            "Embedded Signup belum dikonfigurasi di server (META_APP_ID / META_APP_SECRET)."
          );
        }
        try {
          const onboarded = await onboardEmbeddedSignup({
            appId,
            appSecret,
            code: es.code,
            wabaId: es.wabaId,
            phoneNumberId: es.phoneNumberId,
            pin: es.pin,
          });
          const cfgParsedFinal = cloudApiConfigSchema.safeParse({
            phoneNumberId: onboarded.phoneNumberId,
            token: onboarded.token,
            embeddedSignup: true,
            registrationPin: onboarded.pin,
          });
          if (!cfgParsedFinal.success) {
            return respondError(res, "VALIDATION_ERROR", "Konfigurasi Cloud API tidak valid.");
          }
          config = cfgParsedFinal.data;
          phoneNumber = onboarded.displayNumber || null;
          wabaId = onboarded.wabaId;
          externalId = onboarded.phoneNumberId;
        } catch (err) {
          if (err instanceof EmbeddedSignupError) {
            console.error(
              `[channels/connect] embedded signup failed at ${err.stage}:`,
              err.message
            );
            return respondError(res, "VALIDATION_ERROR", err.message, {
              stage: err.stage,
              retryable: err.retryable,
            });
          }
          return respondError(
            res,
            "VALIDATION_ERROR",
            err instanceof Error ? err.message : "Pendaftaran Embedded Signup gagal."
          );
        }
      } else {
        // Audit 2026-11-29 M18: safeParse + 400 - a malformed config must not
        // escape as an unhandled 500. Token/appSecret may be blank on edit:
        // the stored value is kept (label/WABA-only edits must not demand
        // re-entering secrets).
        const cfgInputSchema = z.object({
          phoneNumberId: z.string().min(1),
          token: z.string().optional(),
          appSecret: z.string().optional(),
          businessAccountId: z.string().optional(),
        });
        const cfgParsed = cfgInputSchema.safeParse(parsed.data.config ?? {});
        if (!cfgParsed.success) {
          return respondError(res, "VALIDATION_ERROR", "Konfigurasi Cloud API tidak valid.");
        }
        const prev = existing ? cloudApiConfigSchema.safeParse(existing.config) : null;
        const prevCfg = prev?.success ? prev.data : null;
        const token = cfgParsed.data.token?.trim() || prevCfg?.token || "";
        if (!token) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            "Access Token wajib diisi."
          );
        }
        // PRD 15 amendment (owner 2026-11-24, tenant-own-WABA model): the app
        // secret is the TENANT's Meta app secret - stored per channel in the
        // DB, never env (HMAC would never match another app's secret).
        // Required on a NEW channel; on reconfig an empty field keeps the
        // stored secret (label-only edits must not demand re-entry).
        const keepEmbedded =
          prevCfg?.embeddedSignup === true && !cfgParsed.data.appSecret?.trim();
        const appSecret = cfgParsed.data.appSecret?.trim() || prevCfg?.appSecret;
        if (!appSecret && !keepEmbedded) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            "App Secret wajib diisi (Meta App Dashboard > Settings > Basic milik aplikasi Anda)."
          );
        }
        const businessAccountId =
          cfgParsed.data.businessAccountId?.trim() || prevCfg?.businessAccountId;
        const cfgParsedFinal = cloudApiConfigSchema.safeParse({
          phoneNumberId: cfgParsed.data.phoneNumberId.trim(),
          token,
          ...(appSecret ? { appSecret } : {}),
          ...(businessAccountId ? { businessAccountId } : {}),
          ...(keepEmbedded
            ? {
                embeddedSignup: true,
                ...(prevCfg?.registrationPin
                  ? { registrationPin: prevCfg.registrationPin }
                  : {}),
              }
            : {}),
        });
        if (!cfgParsedFinal.success) {
          return respondError(res, "VALIDATION_ERROR", "Konfigurasi Cloud API tidak valid.");
        }
        const cfg = cfgParsedFinal.data;
        // Verify against Meta BEFORE storing anything or checking duplicates:
        // a wrong ID/token must fail immediately with Meta's own error.
        try {
          const verified = await verifyPhoneNumberId(cfg.phoneNumberId, cfg.token);
          phoneNumber = verified.displayNumber || null;
          wabaId = cfg.businessAccountId ?? verified.wabaId;
        } catch (err) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            err instanceof Error ? err.message : "Verifikasi Meta gagal."
          );
        }
        externalId = cfg.phoneNumberId;
        config = cfg;
      }
      if (!externalId) {
        return respondError(res, "INTERNAL_ERROR", "Phone Number ID tidak terbaca.");
      }
      // One phone number ID belongs to exactly one tenant (PRD 15 security).
      // Cross-tenant lookup: bypass context.
      const dupe = await withSystemContext(async () =>
        prisma.channel.findFirst({
          where: { provider: "CLOUD_API", externalId },
        })
      );
      if (dupe && dupe.id !== existing?.id) {
        if (
          es &&
          dupe.tenantId === tenantId &&
          dupe.status === "CONNECTED" &&
          !dupe.archivedAt &&
          hasEmbeddedSignupConfig(dupe.config)
        ) {
          return res.status(200).json(apiOk(connectResultFromChannel(dupe)));
        }
        return respondError(
          res,
          "VALIDATION_ERROR",
          dupe.tenantId === tenantId
            ? "Nomor WhatsApp ini sudah terdaftar di workspace ini."
            : "Nomor WhatsApp ini sudah terhubung ke workspace lain."
        );
      }
      // No verify token here: it lives on the Tenant row (tenant-own-WABA,
      // PRD 15 amendment 2026-11-24), minted at provisioning.
      status = "CONNECTED";
    } else {
      // Audit 2026-11-29 M18: safeParse + 400, same as the Cloud API branch.
      const baileysParsed = baileysConfigSchema.safeParse(parsed.data.config);
      if (!baileysParsed.success) {
        return respondError(res, "VALIDATION_ERROR", "Konfigurasi Baileys tidak valid.");
      }
      const cfg = baileysParsed.data;
      if (!cfg.tosAcknowledged) {
        return respondError(
          res,
          "PERMISSION_DENIED",
          "Baileys berisiko banned. Owner harus menyetujui tosAcknowledged sebelum mengaktifkan."
        );
      }
      config = cfg;
      status = "DISCONNECTED"; // until the QR is scanned and the socket opens
    }

    // Create a new channel, or reconfigure the named one. Baileys: do NOT
    // write status here - socket events own it (open writes CONNECTED, a
    // fatal close writes DISCONNECTED).
    let channel: Channel;
    try {
      channel = existing
        ? await prisma.channel.update({
            where: { id: existing.id },
            data: rePairOnly
              ? // KELOLA re-pair: pairing config only (audit run-4).
                { config }
              : {
                  agentId: agentId ?? existing.agentId,
                  label,
                  ...(provider === "CLOUD_API"
                    ? { config, status, phoneNumber, externalId, wabaId }
                    : { config }),
                },
          })
        : await prisma.channel.create({
            data: {
              tenantId,
              agentId,
              type: "WHATSAPP",
              provider,
              label,
              config,
              status,
              ...(provider === "CLOUD_API"
                ? { phoneNumber, externalId, wabaId }
                : {}),
            },
          });
    } catch (err) {
      console.error(`[channels/connect] channel save failed:`, err);
      return respondError(res, "INTERNAL_ERROR", "Gagal menyimpan saluran.", {
        stage: "channel_save",
        retryable: true,
      });
    }

    // Best-effort template sync right after a Cloud API channel connects or
    // its WABA ID changes; a sync failure never blocks the connection - the
    // owner can retry from the Template Pesan page.
    if (provider === "CLOUD_API" && wabaId) {
      await syncMetaTemplates(tenantId).catch(() => undefined);
    }

    let qr: string | null = null;
    let code: string | null = null;
    let open = false;
    // Owner report 2026-12-01: a brand-new channel whose QR never appeared was
    // left behind as a DISCONNECTED row, so every failed "generate QR" click
    // created another duplicate. Track whether THIS request created the row.
    const createdNow = !existing;
    // Baileys reconfigure of an already-connected channel: a label/agent
    // edit must NOT re-pair (spawns a needless QR flow and can 440-fight
    // the live session). The QR command runs only for new channels or
    // disconnected ones - re-pairing is Tautkan Ulang's explicit job.
    const skipBaileysPair = provider === "BAILEYS" && existing?.status === "CONNECTED";
    if (provider === "BAILEYS" && !skipBaileysPair) {
      const method = parsed.data.method ?? "QR";
      let pairingNumber: string | undefined;
      if (method === "CODE") {
        if (!parsed.data.pairingNumber) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            "Nomor WhatsApp wajib diisi untuk metode kode pairing."
          );
        }
        try {
          pairingNumber = normalizePhone(parsed.data.pairingNumber);
        } catch {
          return respondError(
            res,
            "VALIDATION_ERROR",
            "Nomor WhatsApp tidak valid. Gunakan format 08xx atau 628xx."
          );
        }
      }
      // Phase 6: the socket lives in the worker - pairing is a command the
      // worker executes (it applies stealLease on the owner's behalf).
      const cmdId = await createChannelCommand({
        tenantId,
        channelId: channel.id,
        kind: "CONNECT",
        requestedBy: session.user.id,
        request: method === "CODE" ? { method, pairingNumber } : {},
      });
      const result = await awaitChannelCommand(cmdId, 25_000);
      qr = result.qr;
      code = result.code;
      open = result.open;
      if (!qr && !code && !open) {
        // A channel that never paired must not survive a failed QR attempt:
        // retrying "generate QR" would otherwise create one duplicate row per
        // click (owner report 2026-12-01).
        if (createdNow) {
          await prisma.channel.delete({ where: { id: channel.id } }).catch((err) => {
            console.error(
              `[channels/connect] cleanup of unpaired channel ${channel.id} failed:`,
              err
            );
          });
        }
        if (isFatalDisconnect(result.closeCode)) {
          return respondError(
            res,
            "VALIDATION_ERROR",
            "WhatsApp menolak koneksi (401). Di telepon: hapus perangkat lama ATTCos dari WhatsApp > Setelan > Perangkat Tertaut, tunggu sekitar 1 jam tanpa mencoba lagi, lalu klik Tampilkan QR sekali lagi."
          );
        }
        if (!result.done && !result.failed) {
          return respondError(
            res,
            "INTERNAL_ERROR",
            "Worker tidak merespons - layanan pesan belum siap. Coba lagi sebentar."
          );
        }
        return respondError(
          res,
          "VALIDATION_ERROR",
          result.error ??
            "QR tidak berhasil dibuat. Tunggu sebentar, lalu klik Tampilkan QR lagi."
        );
      }
    }

    return res.status(200).json(
      apiOk({
        ...connectResultFromChannel(channel, open ? "CONNECTED" : channel.status),
        qr,
        code,
      })
    );
  });
}

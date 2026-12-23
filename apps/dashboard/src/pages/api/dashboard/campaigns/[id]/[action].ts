import type { NextApiRequest, NextApiResponse } from "next";
import type { Campaign } from "@prisma/client";
import { getAuthSession } from "@attcos/core/lib/auth";
import { requireFeatureApi } from "@attcos/core/lib/feature-guard";
import prisma from "@attcos/core/lib/db";
import { logHuman } from "@attcos/core/lib/audit";
import { requireTenant, respondError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { canRunCampaigns } from "@attcos/core/lib/campaign-access";
import { nextCampaignOccurrence, scheduleTz, type ScheduleConfig } from "@attcos/core/lib/campaign-schedule";
import { listTemplates } from "@attcos/core/lib/message-templates";
import {
  channelWabaId,
  findMetaTemplateForWaba,
} from "@attcos/core/lib/template-scope";
import { parseStoredScheduleConfig, type CampaignRow } from "@attcos/core/types/campaign";

// Activate (DRAFT/PAUSED → ACTIVE) and pause (ACTIVE → PAUSED).
// Activation computes the first nextRunAt from the schedule; ONCE requires a
// future startAt. Pause holds in-flight PENDING rows - they resume on activate.

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<CampaignRow>>
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  }
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");

  if (!(await requireFeatureApi(session, res, "campaigns"))) return;
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (!canRunCampaigns(session)) {
      return respondError(res, "PERMISSION_DENIED", "Tidak punya izin kampanye.");
    }

    const { id, action } = req.query;
    if (typeof id !== "string" || (action !== "activate" && action !== "pause")) {
      return respondError(res, "VALIDATION_ERROR", "Permintaan tidak valid.");
    }

    const existing = await prisma.campaign.findFirst({ where: { id, tenantId } });
    if (!existing) return respondError(res, "NOT_FOUND", "Kampanye tidak ditemukan.");

    if (action === "pause") {
      if (existing.status !== "ACTIVE") {
        return respondError(res, "VALIDATION_ERROR", "Kampanye tidak sedang aktif.");
      }
      // Audit run-3 (campaign.activate_stale_autopaused): an explicit owner
      // pause clears the auto-pause marker so a later admin tenant-reactivate
      // can no longer force-resume this campaign over the owner's decision.
      const updated = await prisma.campaign.update({
        where: { id },
        data: { status: "PAUSED", autoPaused: false },
      });
      await logHuman({
        tenantId,
        action: "campaign.pause",
        entityType: "Campaign",
        entityId: id,
        beforeValue: existing,
        afterValue: updated,
      });
      return res.status(200).json(apiOk(serialize(updated)));
    }

    // activate
    if (existing.status !== "DRAFT" && existing.status !== "PAUSED") {
      return respondError(res, "VALIDATION_ERROR", "Kampanye sudah aktif.");
    }
    const channel = await prisma.channel.findUnique({ where: { id: existing.channelId } });
    if (!channel || channel.status !== "CONNECTED") {
      return respondError(res, "VALIDATION_ERROR", "Saluran belum terhubung - sambungkan dulu di halaman Saluran.");
    }
    if (
      existing.sendKind === "META_TEMPLATE" &&
      existing.metaName &&
      channel.provider === "CLOUD_API"
    ) {
      const wabaId = channelWabaId(channel);
      const template = findMetaTemplateForWaba(
        await listTemplates(tenantId),
        existing.metaName,
        existing.metaLanguage ?? "id",
        wabaId
      );
      if (!wabaId || !template) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          `Template "${existing.metaName}" bukan milik saluran ${channel.label || channel.id}. Ubah template atau saluran kampanye dulu.`
        );
      }
    }
    const now = new Date();
    const config = existing.scheduleConfig as ScheduleConfig;
    let next: Date | null;
    if (existing.scheduleKind === "ONCE") {
      next = config.startAt ? new Date(config.startAt) : null;
      if (!next || next.getTime() <= now.getTime()) {
        return respondError(res, "VALIDATION_ERROR", "Waktu kampanye sekali jalan harus di masa depan.");
      }
    } else {
      next = nextCampaignOccurrence(existing.scheduleKind, config, now, scheduleTz());
      if (!next) {
        return respondError(res, "VALIDATION_ERROR", "Jadwal tidak valid.");
      }
    }
    const updated = await prisma.campaign.update({
      where: { id },
      // Audit run-3: activate also clears the auto-pause marker - the owner
      // has explicitly re-engaged the campaign.
      data: { status: "ACTIVE", nextRunAt: next, autoPaused: false },
    });
    await logHuman({
      tenantId,
      action: "campaign.activate",
      entityType: "Campaign",
      entityId: id,
      beforeValue: existing,
      afterValue: updated,
    });
    return res.status(200).json(apiOk(serialize(updated)));
  });
}

function serialize(c: Campaign): CampaignRow {
  return {
    id: c.id,
    channelId: c.channelId,
    name: c.name,
    status: c.status,
    autoPaused: c.autoPaused,
    audience: c.audience,
    categoryIds: c.categoryIds,
    tagIds: c.tagIds,
    contactIds: c.contactIds,
    sendKind: c.sendKind,
    body: c.body,
    imageIds: c.imageIds,
    metaName: c.metaName,
    metaLanguage: c.metaLanguage,
    scheduleKind: c.scheduleKind,
    scheduleConfig: parseStoredScheduleConfig(c.id, c.scheduleConfig),
    delaySeconds: c.delaySeconds,
    delayMaxSeconds: c.delayMaxSeconds,
    nextRunAt: c.nextRunAt?.toISOString() ?? null,
    lastRunAt: c.lastRunAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
  };
}

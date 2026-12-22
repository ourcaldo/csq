import type { Session } from "next-auth";
import { z } from "zod";
import { requirePermission } from "@attcos/core/lib/auth";
import { manageChannelIds } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import { requireTenant } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { cloudApiConfigSchema, baileysConfigSchema } from "@attcos/core/types/whatsapp";
import type { AgentItem, ChannelView } from "@/components/dashboard/channels/types";

// Shared channel list query for the API route and the Saluran page SSR
// (initial render already has channels instead of zero counts and skeleton).

type RawChannel = {
  id: string;
  provider: string;
  type: string;
  status: string;
  label: string;
  agentId: string | null;
  phoneNumber: string | null;
  externalId: string | null;
  wabaId: string | null;
  archivedAt: Date | null;
  config: unknown;
  createdAt: Date;
  updatedAt: Date;
};

function sanitize(channel: RawChannel): ChannelView {
  let phoneNumberId: string | undefined;
  let tosAcknowledged: boolean | undefined;
  let wabaId = channel.wabaId;
  if (channel.provider === "CLOUD_API") {
    const parsed = cloudApiConfigSchema.safeParse(channel.config);
    if (parsed.success) {
      phoneNumberId = parsed.data.phoneNumberId;
      wabaId = wabaId ?? parsed.data.businessAccountId ?? null;
    }
  } else if (channel.provider === "BAILEYS") {
    const parsed = baileysConfigSchema.safeParse(channel.config);
    if (parsed.success) tosAcknowledged = parsed.data.tosAcknowledged;
  }
  return {
    id: channel.id,
    provider: z.enum(["CLOUD_API", "BAILEYS"]).parse(channel.provider),
    type: z.enum(["WHATSAPP"]).parse(channel.type),
    status: channel.status,
    label: channel.label,
    agentId: channel.agentId,
    phoneNumber: channel.phoneNumber,
    externalId: channel.externalId,
    wabaId,
    archivedAt: channel.archivedAt ? channel.archivedAt.toISOString() : null,
    ...(phoneNumberId !== undefined ? { phoneNumberId } : {}),
    ...(tosAcknowledged !== undefined ? { tosAcknowledged } : {}),
    canManage: false,
    createdAt: channel.createdAt.toISOString(),
    updatedAt: channel.updatedAt.toISOString(),
  };
}

export async function listChannelsForSession(
  session: Session,
  includeArchived: boolean
): Promise<ChannelView[]> {
  const tenantId = requireTenant(session);
  return withTenantContext(tenantId, async () => {
    const channels = await prisma.channel.findMany({
      where: { tenantId, ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: { createdAt: "asc" },
    });
    const manageIds = await manageChannelIds(session);
    return channels.map((c) => ({
      ...sanitize(c),
      canManage: manageIds === null || manageIds.includes(c.id),
    }));
  });
}

export async function listAgentOptionsForSession(
  session: Session
): Promise<AgentItem[]> {
  if (!requirePermission(session, "agent.lihat")) return [];
  const tenantId = requireTenant(session);
  return withTenantContext(tenantId, () =>
    prisma.agent.findMany({
      where: { tenantId },
      select: { id: true, name: true, status: true },
      orderBy: { createdAt: "asc" },
    })
  );
}

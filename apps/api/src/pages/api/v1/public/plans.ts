import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@attcos/core/lib/db";
import { withSystemContext } from "@attcos/core/lib/tenant-context";
import { FREE_ENTITLEMENTS } from "@attcos/core/lib/entitlements";

// Public plan catalog (owner request 2026-12-13): the source for the pricing
// section on the marketing page (attcos.com). UNAUTHENTICATED - it publishes
// only marketing facts (name, price, caps, feature keys, featured flag),
// never quotas, tenants, or money owed. The Free card is the product constant
// (PRD 14: Free is planId = NULL, not a catalog row).

export type PublicPlan = {
  id: string | null;
  name: string;
  priceIdr: number;
  featured: boolean;
  aiCreditsPerMonth: number | null;
  mauLimit: number | null;
  staffLimit: number | null;
  channelLimit: number | null;
  agentLimit: number | null;
  mediaBytesLimit: number | null;
  features: string[];
};

// Same shape, but the Free card has a real id (null means "no catalog row").
const freeCard: Omit<PublicPlan, "id"> = {
  name: FREE_ENTITLEMENTS.planName ?? "Free",
  priceIdr: 0,
  featured: false,
  aiCreditsPerMonth: FREE_ENTITLEMENTS.aiCreditsPerMonth,
  mauLimit: FREE_ENTITLEMENTS.mauLimit,
  staffLimit: FREE_ENTITLEMENTS.staffLimit,
  channelLimit: FREE_ENTITLEMENTS.channelLimit,
  agentLimit: FREE_ENTITLEMENTS.agentLimit,
  mediaBytesLimit: FREE_ENTITLEMENTS.mediaBytesLimit,
  features: FREE_ENTITLEMENTS.features,
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const plans: PublicPlan[] = await withSystemContext(async () => {
    const rows = await prisma.plan.findMany({
      orderBy: { priceIdr: "asc" },
      select: {
        id: true,
        name: true,
        priceIdr: true,
        featured: true,
        aiCreditsPerMonth: true,
        mauLimit: true,
        staffLimit: true,
        channelLimit: true,
        agentLimit: true,
        mediaBytesLimit: true,
        features: true,
      },
    });
    const free: PublicPlan = { id: null, ...freeCard };
    return [free, ...rows];
  });

  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300");
  return res.status(200).json({ items: plans });
}

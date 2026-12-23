import type { AiCreditSource } from "@prisma/client";
import prisma from "@attcos/core/lib/db";
import { withTenantTransaction } from "@attcos/core/lib/tenant-context";
import { getTenantEntitlements, monthStartUtc } from "@attcos/core/lib/entitlements";

// AI credit ledger (PRD 14). One row per charged unit, unique per
// (tenant, source, ref) so retries and double drains cannot double charge.

export type CreditStatus = {
  used: number;
  limit: number | null;
  exhausted: boolean;
};

export async function getCreditStatus(
  tenantId: string,
  since: Date = monthStartUtc()
): Promise<CreditStatus> {
  const [entitlements, sum] = await Promise.all([
    getTenantEntitlements(tenantId),
    prisma.aiCreditUsage.aggregate({
      where: { tenantId, createdAt: { gte: since } },
      _sum: { credits: true },
    }),
  ]);
  const used = sum._sum.credits ?? 0;
  const limit = entitlements.aiCreditsPerMonth;
  return { used, limit, exhausted: limit !== null && used >= limit };
}

export async function chargeCredits(input: {
  tenantId: string;
  source: AiCreditSource;
  refId: string;
  note?: string;
  limit?: number | null;
  since?: Date;
}): Promise<boolean> {
  const since = input.since ?? monthStartUtc();
  return withTenantTransaction(input.tenantId, async (tx) => {
    if (input.limit !== null && input.limit !== undefined) {
      // Serialize reservations per tenant so concurrent advances cannot all
      // read the same used total and overshoot the monthly limit.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.tenantId}))`;
    }
    const duplicate = await tx.aiCreditUsage.findFirst({
      where: { tenantId: input.tenantId, source: input.source, refId: input.refId },
      select: { id: true },
    });
    if (duplicate) return true;
    if (input.limit !== null && input.limit !== undefined) {
      const sum = await tx.aiCreditUsage.aggregate({
        where: { tenantId: input.tenantId, createdAt: { gte: since } },
        _sum: { credits: true },
      });
      if ((sum._sum.credits ?? 0) >= input.limit) return false;
    }
    await tx.aiCreditUsage.createMany({
      data: [
        {
          tenantId: input.tenantId,
          source: input.source,
          refId: input.refId,
          note: input.note,
        },
      ],
      skipDuplicates: true,
    });
    return true;
  });
}

import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { logAction } from "@attcos/core/lib/audit";
import { sendApprovalFollowUp } from "@attcos/core/lib/agent-outbox";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiError, apiOk, type ApiResponse } from "@attcos/core/types/api";

// POST /api/dashboard/approvals/[id]/reject - owner rejects a pending action.
// Does NOT execute the action; marks the Approval REJECTED and logs an audit
// entry. OWNER only [FR-AP-005].
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<{ id: string; status: string }>>
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json(apiError("INTERNAL_ERROR", "Method not allowed"));
  }

  const session = await getAuthSession(req, res);
  if (!session) {
    return res.status(401).json(apiError("UNAUTHORIZED", "Authentication required"));
  }
  if (!requirePermission(session, "approval.putuskan")) {
    return res
      .status(403)
      .json(apiError("PERMISSION_DENIED", "Only owners can reject actions"));
  }

  const tenantId = session.user.tenantId;

  return withTenantContext(tenantId, async () => {
    const id = typeof req.query.id === "string" ? req.query.id : undefined;
    if (!id) {
      return res.status(400).json(apiError("VALIDATION_ERROR", "Missing approval id"));
    }

    const approval = await prisma.approval.findUnique({ where: { id } });
    if (!approval || approval.tenantId !== tenantId) {
      return res.status(404).json(apiError("NOT_FOUND", "Approval not found"));
    }
    if (approval.status !== "PENDING") {
      return res
        .status(400)
        .json(apiError("VALIDATION_ERROR", "Approval already resolved"));
    }

    // Atomic claim (audit run-1, approval-resolution.race): conditional
    // update so a racing reject can never overwrite an APPROVED row (or race
    // an in-flight execution) - count 0 means someone else resolved it first.
    const rejected = await prisma.approval.updateMany({
      where: { id, tenantId, status: "PENDING" },
      data: {
        status: "REJECTED",
        resolvedById: session.user.id,
        resolvedAt: new Date(),
      },
    });
    if (rejected.count !== 1) {
      return res
        .status(400)
        .json(apiError("VALIDATION_ERROR", "Approval already resolved"));
    }

    await logAction({
      tenantId: approval.tenantId,
      agentId: approval.agentId,
      action: approval.action,
      entityType: approval.entityType,
      entityId: approval.id,
      approvalStatus: "REJECTED",
    });

    // G1: close the loop - tell the customer the owner declined. Best-effort,
    // fire-and-forget so the owner's reject response is never delayed or failed
    // by the WhatsApp send.
    void sendApprovalFollowUp({ approvalId: id, approved: false }).catch(
      (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[approval-followup] reject ${id} failed: ${msg}`);
      }
    );

    return res.status(200).json(apiOk({ id, status: "REJECTED" }));
  });
}

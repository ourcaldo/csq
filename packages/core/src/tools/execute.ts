import { Prisma } from "@prisma/client";
import prisma from "@attcos/core/lib/db";
import { getTool } from "@attcos/core/tools";
import { checkPermission } from "@attcos/core/lib/permissions";
import { logAction } from "@attcos/core/lib/audit";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import {
  PLAN_FEATURE_LABELS,
  type PlanFeature,
} from "@attcos/core/types/entitlements";
import type {
  AuditEntryInput,
  ExecuteOutcome,
  ToolContext,
  ApprovalPayload,
} from "@attcos/core/types/tools";

// Owner request 2026-12-14 (plan enforcement audit): a tool whose category
// belongs to a premium module resolves the tenant's entitlements before it
// runs. The Tool Gateway is the single choke point shared by the agent loop,
// the approval executor and /api/v1/tools, so the gate lives here and cannot
// be bypassed by a caller that forgets it.
const TOOL_FEATURE_GATE: Partial<Record<string, PlanFeature>> = {
  deal: "pipeline",
};

async function featureGate(
  tenantId: string,
  toolName: string,
  category: string
): Promise<ExecuteOutcome | null> {
  const required = TOOL_FEATURE_GATE[category];
  if (!required) return null;
  const entitlements = await getTenantEntitlements(tenantId);
  if (entitlements.features.includes(required)) return null;
  await logAction({
    tenantId,
    agentId: null,
    action: toolName,
    entityType: category,
    entityId: "",
    approvalStatus: "NONE",
    afterValue: { blocked: "feature_disabled", feature: required },
  });
  return {
    kind: "feature_disabled",
    message: `Fitur ${PLAN_FEATURE_LABELS[required]} tidak aktif di paket ${
      entitlements.planName ?? "tenant"
    }.`,
  };
}

// JSON-safe coercion for Prisma Json inputs. Round-tripping through JSON
// guarantees the value is JSON-serializable (drops undefined, converts Decimal
// if any slipped through) and yields a value assignable to InputJsonValue -
// without a type assertion.
function toJson(v: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(v));
}

type ExecuteArgs = {
  toolName: string;
  tenantId: string;
  agentId: string;
  params: Record<string, unknown>;
  customerPhone?: string;
  // G1: routing context so a pending approval can be replied to the
  // originating customer conversation once the owner resolves it.
  conversationId?: string;
  channelId?: string;
};

// The single entry point between agents and business data (SDD §4.4 / §6.2).
// Order: lookup tool → validate params (Zod) → check permission → (denied:
// audit + PERMISSION_DENIED) / (approval required: create Approval + audit
// PENDING + return payload, do NOT execute) / (allowed: run handler, handler
// audits its own before/after with approvalStatus stamped NONE here).
export async function executeTool(args: ExecuteArgs): Promise<ExecuteOutcome> {
  const tool = getTool(args.toolName);
  if (!tool) {
    return { kind: "tool_not_found" };
  }

  // Plan gate: a tool in a feature-gated category needs the entitlement.
  const blockedByFeature = await featureGate(args.tenantId, args.toolName, tool.category);
  if (blockedByFeature) return blockedByFeature;

  const parsed = tool.parameters.safeParse(args.params);
  if (!parsed.success) {
    return {
      kind: "validation_error",
      message: parsed.error.issues[0]?.message ?? "Invalid parameters",
    };
  }

  const perm = await checkPermission(args.tenantId, args.agentId, args.toolName);
  if (!perm.allowed) {
    // Safety moment: an unauthorized write is blocked AND audited - never
    // executed. [FR-AL-004, PRD §27]
    await logAction({
      tenantId: args.tenantId,
      agentId: args.agentId,
      action: args.toolName,
      entityType: tool.category,
      entityId: "",
      approvalStatus: "NONE",
      customerPhone: args.customerPhone,
    });
    return { kind: "permission_denied" };
  }

  if (perm.requiresApproval) {
    // Snapshot before/after for the approval queue without executing.
    let before: Prisma.InputJsonValue = {};
    let after: Prisma.InputJsonValue = toJson(parsed.data);
    if (tool.describeChange) {
      try {
        const change = await tool.describeChange(parsed.data, {
          tenantId: args.tenantId,
          prisma,
        });
        before = change.proposedBefore;
        after = change.proposedAfter;
      } catch {
        // Keep the defaults; the approval still records the raw params.
      }
    }
    const approval = await prisma.approval.create({
      data: {
        tenantId: args.tenantId,
        agentId: args.agentId,
        action: args.toolName,
        entityType: tool.category,
        entityId: "",
        proposedBefore: before,
        proposedAfter: after,
        params: toJson(parsed.data),
        status: "PENDING",
        // G1: remember where this approval came from so the resolved result
        // can be sent back to the customer.
        conversationId: args.conversationId,
        channelId: args.channelId,
        customerPhone: args.customerPhone,
      },
    });
    await logAction({
      tenantId: args.tenantId,
      agentId: args.agentId,
      action: args.toolName,
      entityType: tool.category,
      entityId: approval.id,
      approvalStatus: "PENDING",
      customerPhone: args.customerPhone,
    });
    const payload: ApprovalPayload = {
      approvalId: approval.id,
      action: args.toolName,
      proposedBefore: before,
      proposedAfter: after,
    };
    return { kind: "approval_required", payload };
  }

  // Allowed, no approval: run the handler. The handler calls ctx.audit with
  // before/after; this closure stamps approvalStatus = NONE and tenant/agent.
  const auditFn = (entry: AuditEntryInput): Promise<void> =>
    logAction({
      tenantId: args.tenantId,
      agentId: args.agentId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      beforeValue: entry.beforeValue,
      afterValue: entry.afterValue,
      approvalStatus: "NONE",
      customerPhone: entry.customerPhone ?? args.customerPhone,
    });

  const ctx: ToolContext = {
    tenantId: args.tenantId,
    agentId: args.agentId,
    params: parsed.data,
    prisma,
    audit: auditFn,
    conversationId: args.conversationId,
    customerPhone: args.customerPhone,
  };

  try {
    const result = await tool.handler(ctx);
    return { kind: "ok", result };
  } catch (err) {
    // Log details server-side; return a generic message to the agent.
    console.error(
      `[executeTool] ${args.toolName} threw for tenant ${args.tenantId} agent ${args.agentId}:`,
      err
    );
    return { kind: "internal_error", message: "Tool execution failed" };
  }
}

type ExecuteApprovedArgs = {
  approvalId: string;
  tenantId: string;
  resolvedByUserId: string;
};

// Owner approved a pending action: re-validate the stored params and run the
// handler, stamping audit entries APPROVED. The approval is only marked
// APPROVED if the handler succeeds; on failure it stays PENDING (retryable).
// Permission is not re-checked - approval is the owner's explicit grant.
export async function executeApprovedAction(
  args: ExecuteApprovedArgs
): Promise<ExecuteOutcome> {
  const approval = await prisma.approval.findUnique({
    where: { id: args.approvalId },
  });
  if (!approval) {
    return { kind: "not_found", message: "Approval not found" };
  }
  if (approval.tenantId !== args.tenantId) {
    return { kind: "permission_denied" };
  }
  if (approval.status !== "PENDING") {
    return {
      kind: "validation_error",
      message: "Approval already resolved",
    };
  }

  // L5: resolve the tool BEFORE the PENDING -> APPROVED claim - a removed or
  // renamed tool must not burn the approval permanently.
  const tool = getTool(approval.action);
  if (!tool) {
    return { kind: "tool_not_found" };
  }

  // Plan gate before the claim too: a downgrade since the approval was
  // created must not execute a now-disabled feature, and must not burn the
  // approval (it stays PENDING until the feature returns or it is rejected).
  const blockedByFeature = await featureGate(args.tenantId, approval.action, tool.category);
  if (blockedByFeature) return blockedByFeature;

  // Re-validate stored params BEFORE claiming: schema drift must not burn the
  // approval or leave it stuck in APPROVED.
  const parsed = tool.parameters.safeParse(approval.params ?? {});
  if (!parsed.success) {
    return {
      kind: "validation_error",
      message: parsed.error.issues[0]?.message ?? "Invalid stored parameters",
    };
  }

  // Atomic claim BEFORE any side effect (audit run-1,
  // approval-resolution.race): flipping PENDING -> APPROVED with a
  // conditional update means exactly one concurrent request can win; the
  // loser sees count 0 and must not execute. Mirrors the campaign engine's
  // claim (campaign-engine.ts PENDING -> SENDING). On handler failure the
  // claim reverts to PENDING so the retryable-on-failure design is kept.
  const claimed = await prisma.approval.updateMany({
    where: {
      id: approval.id,
      tenantId: args.tenantId,
      status: "PENDING",
    },
    data: {
      status: "APPROVED",
      resolvedById: args.resolvedByUserId,
      resolvedAt: new Date(),
    },
  });
  if (claimed.count !== 1) {
    return {
      kind: "validation_error",
      message: "Approval already resolved",
    };
  }

  const revertClaim = async (): Promise<void> => {
    await prisma.approval
      .updateMany({
        where: {
          id: approval.id,
          status: "APPROVED",
          resolvedById: args.resolvedByUserId,
        },
        data: { status: "PENDING", resolvedById: null, resolvedAt: null },
      })
      .catch(() => undefined);
  };

  const auditFn = (entry: AuditEntryInput): Promise<void> =>
    logAction({
      tenantId: approval.tenantId,
      agentId: approval.agentId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      beforeValue: entry.beforeValue,
      afterValue: entry.afterValue,
      approvalStatus: "APPROVED",
      customerPhone: entry.customerPhone,
    });

  const ctx: ToolContext = {
    tenantId: approval.tenantId,
    agentId: approval.agentId ?? "",
    params: parsed.data,
    prisma,
    audit: auditFn,
    // Re-expose the originating conversation's routing context so approved
    // replay of context-aware tools (customer.update, conversation.handoff)
    // resolves identity the same way the original call did.
    conversationId: approval.conversationId ?? undefined,
    customerPhone: approval.customerPhone ?? undefined,
  };

  try {
    const result = await tool.handler(ctx);
    if (!result.success) {
      await revertClaim();
      const message = result.error ?? "Approved action failed";
      if (result.errorCode === "NOT_FOUND") {
        return { kind: "not_found", message };
      }
      if (
        result.errorCode === "VALIDATION_ERROR" ||
        result.errorCode === "PERMISSION_DENIED"
      ) {
        return { kind: "validation_error", message };
      }
      return { kind: "internal_error", message };
    }
    // Status was already flipped by the atomic claim above; only stamp the
    // resolvedAt again (harmless) - no unconditional overwrite that a racing
    // reject could abuse.
    return { kind: "ok", result };
  } catch (err) {
    console.error(
      `[executeApprovedAction] ${approval.action} threw for approval ${approval.id}:`,
      err
    );
    // Revert the claim so the approval stays retryable (design: stays PENDING
    // on failure) - conditional again so nothing overwrites a concurrently
    // resolved row.
    await revertClaim();
    return { kind: "internal_error", message: "Approved action failed to execute" };
  }
}

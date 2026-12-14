// PRD 14 amendment 2026-11-28: an ISSUED invoice unpaid more than the grace
// window past its due date downgrades the tenant to the Free entitlements
// (plan stashed on Tenant.overduePlanId) until every invoice is paid or
// voided. The decision is pure so the scheduler tick and the self-check
// share one rule.
// Owner request 2026-12-14: the grace window is no longer hardcoded - the
// scheduler passes the admin-configured BillingSetting.graceDays (default 7).
export const OVERDUE_GRACE_DAYS = 7;

export function overdueCutoff(now = new Date(), graceDays = OVERDUE_GRACE_DAYS): Date {
  return new Date(now.getTime() - graceDays * 24 * 60 * 60 * 1000);
}

export function isInvoiceOverdue(
  dueAt: Date,
  now = new Date(),
  graceDays = OVERDUE_GRACE_DAYS
): boolean {
  return dueAt.getTime() < overdueCutoff(now, graceDays).getTime();
}

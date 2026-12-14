import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { AdminShell } from "@/components/admin-shell";
import { btnPrimary } from "@/components/console";
import { showToast } from "@/components/toast";
import { withAdminAuth } from "@/lib/admin-auth";
import { useAdminApi, adminFetch } from "@/lib/admin-api";

// Platform Settings > Financial: settlement bank account and payment terms.
// Split out of the Billing ledger (owner request 2026-12-14): the ledger is a
// working page on the main sidebar, bank & terms are platform configuration.

type Settings = {
  bankName: string | null;
  bankAccountNumber: string | null;
  bankAccountHolder: string | null;
  dueDays: number;
  graceDays: number;
};

export const getServerSideProps = withAdminAuth(async () => ({ props: {} }));

export default function FinancialPage() {
  const { data: settings, refresh } = useAdminApi<Settings>("/api/admin/billing-settings");
  const [form, setForm] = useState({
    bankName: "", bankAccountNumber: "", bankAccountHolder: "", dueDays: "7", graceDays: "7",
  });
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setForm({
      bankName: settings.bankName ?? "",
      bankAccountNumber: settings.bankAccountNumber ?? "",
      bankAccountHolder: settings.bankAccountHolder ?? "",
      dueDays: String(settings.dueDays),
      graceDays: String(settings.graceDays),
    });
  }, [settings]);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setActionError(null);
    try {
      await adminFetch("/api/admin/billing-settings", "PUT", {
        bankName: form.bankName || null,
        bankAccountNumber: form.bankAccountNumber || null,
        bankAccountHolder: form.bankAccountHolder || null,
        dueDays: parseInt(form.dueDays, 10) || 7,
        graceDays: parseInt(form.graceDays, 10) || 0,
      });
      showToast("Bank & payment terms saved");
      refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to save the settings.");
    } finally {
      setSaving(false);
    }
  }

  const inpCls = "mt-1.5 h-9 w-full rounded-md border border-slate-300 bg-card px-3 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none";

  return (
    <AdminShell title="Financial">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Bank &amp; Payment Terms</h1>
          <p className="mt-1 text-xs text-slate-500">
            Settlement account shown on tenant billing pages, and the overdue / grace windows for issued invoices.
          </p>
        </div>
      </div>

      {actionError && (
        <div className="mt-5 rounded-md border border-slate-200 border-l-2 border-l-red-500 bg-card px-4 py-2.5 text-xs text-red-600">
          {actionError}
        </div>
      )}

      <form onSubmit={save} className="mt-2 divide-y divide-slate-200">
        <div className="grid grid-cols-1 gap-y-4 py-6 md:grid-cols-12 md:gap-x-8">
          <div className="md:col-span-4">
            <span className="text-xs font-semibold text-slate-900">Settlement Bank Account</span>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Displayed on tenant billing pages for manual bank transfer settlement.
            </p>
          </div>
          <div className="grid max-w-2xl grid-cols-1 gap-3.5 sm:grid-cols-3 md:col-span-8">
            <div>
              <label className="block text-xs font-medium text-slate-700">Bank Name</label>
              <input
                type="text"
                value={form.bankName}
                onChange={(e) => setForm({ ...form, bankName: e.target.value })}
                placeholder="BCA"
                className={inpCls}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Account Number</label>
              <input
                type="text"
                value={form.bankAccountNumber}
                onChange={(e) => setForm({ ...form, bankAccountNumber: e.target.value })}
                placeholder="1234567890"
                className={`${inpCls} font-mono`}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Account Holder</label>
              <input
                type="text"
                value={form.bankAccountHolder}
                onChange={(e) => setForm({ ...form, bankAccountHolder: e.target.value })}
                placeholder="PT Attcos Teknologi Indonesia"
                className={inpCls}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-y-4 py-6 md:grid-cols-12 md:gap-x-8">
          <div className="md:col-span-4">
            <span className="text-xs font-semibold text-slate-900">Net Payment &amp; Grace Window</span>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Due days: how long after an invoice is issued it becomes overdue.
              Grace days: how many extra days past the due date a tenant keeps
              its plan before it is automatically downgraded to Free.
            </p>
          </div>
          <div className="grid max-w-xs grid-cols-2 gap-3.5 md:col-span-8">
            <div>
              <label className="block text-xs font-medium text-slate-700">Due Days</label>
              <input
                type="number"
                min={1}
                max={90}
                value={form.dueDays}
                onChange={(e) => setForm({ ...form, dueDays: e.target.value })}
                className={`${inpCls} font-mono`}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Grace Days</label>
              <input
                type="number"
                min={0}
                max={90}
                value={form.graceDays}
                onChange={(e) => setForm({ ...form, graceDays: e.target.value })}
                className={`${inpCls} font-mono`}
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end pt-5">
          <button type="submit" disabled={saving} className={btnPrimary("px-4 py-2")}>
            {saving ? "Saving..." : "Save Billing Settings"}
          </button>
        </div>
      </form>
    </AdminShell>
  );
}

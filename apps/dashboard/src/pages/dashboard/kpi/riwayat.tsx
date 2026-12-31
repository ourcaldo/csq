// /dashboard/kpi/riwayat - closed-period KPI history (PRD 17.5, owner
// direction 2026-12-31): dedicated page behind the Riwayat Periode button on
// /dashboard/kpi. OWNER-only.
import { useState } from "react";
import type { GetServerSideProps } from "next";
import Link from "next/link";
import { ArrowLeft, SlidersHorizontal } from "@phosphor-icons/react";
import { withAuth } from "@attcos/core/lib/auth";
import { useApi } from "@/hooks/use-api";
import type { ListResult } from "@attcos/core/types/dashboard";
import type {
  KpiHistoryRow,
  KpiMetricName,
  KpiPeriodName,
} from "@attcos/core/types/kpi";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { FlushPage } from "@/components/dashboard/flush-page";
import { Pagination } from "@/components/dashboard/pagination";
import { StateNotice } from "@/components/dashboard/state-notice";
import { cn } from "@attcos/ui/lib/utils";

const PAGE_SIZE = 20;

const METRIC_LABELS: Record<KpiMetricName, string> = {
  ORDERS: "Pesanan dibuat",
  DEALS_WON: "Deal menang",
  FIRST_RESPONSE: "Respons chat",
  REPLIES: "Chat direspons",
};

const PERIOD_LABELS: Record<KpiPeriodName, string> = {
  DAY: "per hari",
  WEEK: "per minggu",
  TWO_WEEK: "per 2 minggu",
  MONTH: "per bulan",
};

const PERIOD_FILTER_LABELS: Record<KpiPeriodName, string> = {
  DAY: "Harian",
  WEEK: "Mingguan",
  TWO_WEEK: "2 mingguan",
  MONTH: "Bulanan",
};

const METRIC_FILTER_OPTIONS: KpiMetricName[] = ["ORDERS", "DEALS_WON", "FIRST_RESPONSE", "REPLIES"];
const PERIOD_FILTER_OPTIONS: KpiPeriodName[] = ["DAY", "WEEK", "TWO_WEEK", "MONTH"];

type TargetFilterOption = {
  scope: "TENANT" | "USER";
  userId: string | null;
  userName: string | null;
};

function periodKeyLabel(key: string): string {
  if (key.includes("-H")) return key.replace("-H1", " (awal bulan)").replace("-H2", " (akhir bulan)");
  if (key.includes("-W")) return `Pekan ${key.split("-W")[1]} ${key.split("-W")[0]}`;
  if (key.length === 7)
    return new Date(`${key}-02T00:00:00Z`).toLocaleDateString("id-ID", {
      month: "long",
      year: "numeric",
    });
  return key;
}

export default function KpiHistoryPage() {
  const [page, setPage] = useState(1);
  const [metric, setMetric] = useState("");
  const [period, setPeriod] = useState("");
  const [cakupan, setCakupan] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const { data: targetsData } = useApi<{ items: TargetFilterOption[] }>(
    "/api/dashboard/kpi/targets"
  );
  const staffMap = new Map<string, string>();
  for (const t of targetsData?.items ?? []) {
    if (t.scope === "USER" && t.userId) staffMap.set(t.userId, t.userName ?? "Staf");
  }
  const staffOptions = Array.from(staffMap.entries());

  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (metric) params.set("metric", metric);
  if (period) params.set("period", period);
  if (cakupan === "TENANT") params.set("scope", "TENANT");
  else if (cakupan.startsWith("USER:")) params.set("userId", cakupan.slice(5));
  if (fromDate) params.set("from", fromDate);
  if (toDate) params.set("to", toDate);

  const { data, loading, error } = useApi<ListResult<KpiHistoryRow>>(
    `/api/dashboard/kpi/history?${params.toString()}`
  );
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const hasFilter = Boolean(metric || period || cakupan || fromDate || toDate);

  function resetFilters() {
    setMetric("");
    setPeriod("");
    setCakupan("");
    setFromDate("");
    setToDate("");
    setPage(1);
  }

  return (
    <DashboardShell title="Riwayat Periode KPI" flush>
      <FlushPage>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">Riwayat Periode KPI</h1>
            <p className="mt-1 text-xs text-slate-500">
              Semua periode KPI yang sudah ditutup, terbaru lebih dulu.
            </p>
          </div>
          <Link
            href="/dashboard/kpi"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <ArrowLeft size={14} />
            Kembali ke KPI
          </Link>
        </div>

        {loading && <StateNotice variant="loading" message="Memuat riwayat periode..." className="mt-5" />}
        {error && <StateNotice variant="error" message={error} className="mt-5" />}

        {!loading && !error && (
          <section className="mt-5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-col gap-3 border-b border-slate-200 bg-white px-4 py-3.5 xl:flex-row xl:items-center xl:justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal size={15} className="text-slate-500" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Tabel Riwayat</h2>
                  <p className="mt-0.5 text-xs text-slate-500">{total} periode ditemukan</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter metrik"
                  value={metric}
                  onChange={(e) => {
                    setMetric(e.target.value);
                    setPage(1);
                  }}
                  className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-green-600 focus:outline-none"
                >
                  <option value="">Semua metrik</option>
                  {METRIC_FILTER_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {METRIC_LABELS[m]}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter periode"
                  value={period}
                  onChange={(e) => {
                    setPeriod(e.target.value);
                    setPage(1);
                  }}
                  className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-green-600 focus:outline-none"
                >
                  <option value="">Semua periode</option>
                  {PERIOD_FILTER_OPTIONS.map((p) => (
                    <option key={p} value={p}>
                      {PERIOD_FILTER_LABELS[p]}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter cakupan"
                  value={cakupan}
                  onChange={(e) => {
                    setCakupan(e.target.value);
                    setPage(1);
                  }}
                  className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-green-600 focus:outline-none"
                >
                  <option value="">Semua cakupan</option>
                  <option value="TENANT">Seluruh tenant</option>
                  {staffOptions.map(([id, name]) => (
                    <option key={id} value={`USER:${id}`}>
                      {name}
                    </option>
                  ))}
                </select>

                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    aria-label="Dari tanggal"
                    value={fromDate}
                    max={toDate || undefined}
                    onChange={(e) => {
                      setFromDate(e.target.value);
                      setPage(1);
                    }}
                    className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-green-600 focus:outline-none"
                  />
                  <span className="text-xs text-slate-400">s/d</span>
                  <input
                    type="date"
                    aria-label="Sampai tanggal"
                    value={toDate}
                    min={fromDate || undefined}
                    onChange={(e) => {
                      setToDate(e.target.value);
                      setPage(1);
                    }}
                    className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-green-600 focus:outline-none"
                  />
                </div>

                {hasFilter && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="h-8 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="divide-x divide-slate-200 border-y border-slate-200 bg-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <th className="px-4 py-3">Periode</th>
                    <th className="px-4 py-3">Metrik KPI</th>
                    <th className="px-4 py-3">Cakupan</th>
                    <th className="px-4 py-3 text-right">Aktual</th>
                    <th className="hidden px-4 py-3 text-right sm:table-cell">Target / Batas</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-400">
                        {hasFilter
                          ? "Tidak ada riwayat periode yang sesuai filter."
                          : "Belum ada riwayat periode."}
                      </td>
                    </tr>
                  )}
                  {items.map((h) => {
                    const isResp = h.metric === "FIRST_RESPONSE";
                    return (
                      <tr key={h.id} className="divide-x divide-slate-100 transition-colors hover:bg-slate-50/80">
                        <td className="px-4 py-3.5 text-xs text-slate-700">
                          {periodKeyLabel(h.periodKey)}
                        </td>
                        <td className="px-4 py-3.5">
                          <p className="text-xs font-semibold text-slate-900">{METRIC_LABELS[h.metric]}</p>
                          <p className="mt-0.5 text-[11px] text-slate-500">{PERIOD_LABELS[h.period]}</p>
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-700">
                          {h.scope === "TENANT" ? "Seluruh tenant" : (h.userName ?? "Staf")}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs font-medium tabular-nums text-slate-900">
                          {isResp ? `${h.actual.toFixed(0)}%` : String(Math.round(h.actual))}
                        </td>
                        <td className="hidden px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-700 sm:table-cell">
                          {isResp
                            ? h.thresholdMinutes !== null
                              ? `respons < ${h.thresholdMinutes} mnt`
                              : "-"
                            : String(h.target)}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3.5 text-xs",
                            isResp
                              ? "text-slate-500"
                              : h.achieved
                                ? "text-green-700"
                                : "text-slate-500"
                          )}
                        >
                          {isResp ? "Metrik SLA" : h.achieved ? "Tercapai" : "Tidak tercapai"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="border-t border-slate-200 px-4">
              <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
            </div>
          </section>
        )}
      </FlushPage>
    </DashboardShell>
  );
}

export const getServerSideProps: GetServerSideProps = withAuth<Record<string, unknown>>(
  async () => ({ props: {} }),
  { requiredPermission: "kpi.lihat" }
);

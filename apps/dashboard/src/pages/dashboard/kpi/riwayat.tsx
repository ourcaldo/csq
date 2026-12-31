// /dashboard/kpi/riwayat - closed-period KPI history (PRD 17.5, owner
// direction 2026-12-31): dedicated page behind the Riwayat Periode button on
// /dashboard/kpi. OWNER-only.
import { useState } from "react";
import type { GetServerSideProps } from "next";
import Link from "next/link";
import { ArrowLeft } from "@phosphor-icons/react";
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
  const { data, loading, error } = useApi<ListResult<KpiHistoryRow>>(
    `/api/dashboard/kpi/history?page=${page}&pageSize=${PAGE_SIZE}`
  );
  const items = data?.items ?? [];
  const total = data?.total ?? 0;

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
          <>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-y border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <th className="py-3 pr-4">Periode</th>
                    <th className="px-4 py-3">Metrik KPI</th>
                    <th className="px-4 py-3">Cakupan</th>
                    <th className="px-4 py-3 text-right">Aktual</th>
                    <th className="hidden px-4 py-3 text-right sm:table-cell">Target / Batas</th>
                    <th className="py-3 pl-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 border-b border-slate-200">
                  {items.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-xs text-slate-400">
                        Belum ada riwayat periode.
                      </td>
                    </tr>
                  )}
                  {items.map((h) => {
                    const isResp = h.metric === "FIRST_RESPONSE";
                    return (
                      <tr key={h.id} className="hover:bg-slate-50/80">
                        <td className="py-3.5 pr-4 text-xs text-slate-700">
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
                            "py-3.5 pl-4 text-xs",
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
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
          </>
        )}
      </FlushPage>
    </DashboardShell>
  );
}

export const getServerSideProps: GetServerSideProps = withAuth<Record<string, unknown>>(
  async () => ({ props: {} }),
  { requiredPermission: "kpi.lihat" }
);

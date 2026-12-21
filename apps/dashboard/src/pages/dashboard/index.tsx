// Ringkasan - executive report dashboard. Layout follows the Analytics
// reference (tabs, channel + date range filters, summary chart cards,
// performance strip, conversation table). Every number comes from the real
// /api/dashboard/overview endpoint; no invented concepts.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { GetServerSideProps } from "next";
import Link from "next/link";
import { withAuth } from "@attcos/core/lib/auth";
import { useApi } from "@/hooks/use-api";
import type {
  OverviewConversationRow,
  OverviewHandledBy,
  OverviewProvider,
  OverviewReport,
  OverviewStatus,
} from "@attcos/core/types/overview";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";
import { BadgeStatus } from "@/components/dashboard/badge-status";
import {
  CalendarBlank,
  CaretDown,
  ChatCircleDots,
  DownloadSimple,
  Info,
} from "@phosphor-icons/react";
import { cn } from "@attcos/ui/lib/utils";
import {
  CHART_COLORS,
  LineChart,
  NoData,
  PieChart,
} from "@/components/dashboard/overview-charts";

const TABS: Array<{ value: OverviewHandledBy; label: string }> = [
  { value: "all", label: "Percakapan" },
  { value: "ai", label: "Agent AI" },
  { value: "human", label: "Tim Manusia" },
];

const STATUS_META: Record<
  OverviewStatus,
  { label: string; tone: "green" | "amber" | "neutral"; color: string }
> = {
  OPEN: { label: "Aktif", tone: "green", color: "#22c55e" },
  PENDING: { label: "Menunggu", tone: "amber", color: "#f59e0b" },
  RESOLVED: { label: "Selesai", tone: "neutral", color: "#64748b" },
};

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function todayIso(): string {
  return isoDay(new Date());
}

function addDaysIso(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return isoDay(d);
}

const DEFAULT_RANGE = (() => {
  const to = todayIso();
  return { from: addDaysIso(to, -6), to };
})();

function formatNumber(value: number): string {
  return value.toLocaleString("id-ID");
}

function formatRupiah(value: number): string {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
    notation: value >= 1_000_000 ? "compact" : "standard",
  }).format(value);
}

function formatShortDay(day: string): string {
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

function formatDayLabel(day: string): string {
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatMonthLabel(month: string): string {
  return new Date(`${month}-01T00:00:00.000Z`).toLocaleDateString("id-ID", {
    month: "short",
    timeZone: "UTC",
  });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return (
    d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }) +
    " " +
    d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })
  );
}

function providerLabel(provider: OverviewProvider): string {
  return provider === "CLOUD_API" ? "WhatsApp Resmi" : "WhatsApp Pribadi";
}

function downloadCsv(rows: OverviewConversationRow[], range: { from: string; to: string }) {
  const escape = (value: string | number | null): string => {
    const text = value === null ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = [
    "Pelanggan",
    "Platform",
    "Saluran",
    "Telepon",
    "Status",
    "Ditangani",
    "Pesan",
    "Dibuat",
    "Pesan Terakhir",
  ];
  const lines = [
    header.map((v) => escape(v)).join(","),
    ...rows.map((r) =>
      [
        r.customerName ?? "-",
        providerLabel(r.provider),
        r.channelLabel,
        r.phone,
        STATUS_META[r.status].label,
        r.handler,
        r.messageCount,
        formatDateTime(r.createdAt),
        formatDateTime(r.lastMessageAt),
      ]
        .map((v) => escape(v))
        .join(",")
    ),
  ];
  const blob = new Blob(["\ufeff" + lines.join("\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `ringkasan-${range.from}-${range.to}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function ReportCard({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h2 className="text-base font-semibold text-slate-900">{title}</h2>
            <Info size={15} weight="fill" className="text-green-600" aria-hidden="true" />
          </div>
          {subtitle && <div className="mt-1.5 text-sm text-slate-500">{subtitle}</div>}
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default function DashboardIndex() {
  const [tab, setTab] = useState<OverviewHandledBy>("all");
  const [channelId, setChannelId] = useState("");
  const [range, setRange] = useState(DEFAULT_RANGE);
  const [dateOpen, setDateOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState(DEFAULT_RANGE.from);
  const [draftTo, setDraftTo] = useState(DEFAULT_RANGE.to);
  const [dateError, setDateError] = useState<string | null>(null);
  const dateRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dateOpen) return;
    function onDocClick(e: MouseEvent) {
      if (
        dateRef.current &&
        (!(e.target instanceof Node) || !dateRef.current.contains(e.target))
      ) {
        setDateOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [dateOpen]);

  const params = new URLSearchParams({
    from: range.from,
    to: range.to,
    handledBy: tab,
  });
  if (channelId) params.set("channelId", channelId);
  const { data: report, loading, error } = useApi<OverviewReport>(
    `/api/dashboard/overview?${params.toString()}`
  );

  function openDatePopover() {
    setDraftFrom(range.from);
    setDraftTo(range.to);
    setDateError(null);
    setDateOpen((open) => !open);
  }

  function applyPreset(days: number) {
    const to = todayIso();
    setRange({ from: addDaysIso(to, -(days - 1)), to });
    setDateOpen(false);
  }

  function applyCustomRange() {
    if (!draftFrom || !draftTo) {
      setDateError("Pilih tanggal mulai dan akhir.");
      return;
    }
    if (draftFrom > draftTo) {
      setDateError("Tanggal mulai harus sebelum tanggal akhir.");
      return;
    }
    if (draftFrom < addDaysIso(draftTo, -365)) {
      setDateError("Rentang tanggal maksimal 366 hari.");
      return;
    }
    setRange({ from: draftFrom, to: draftTo });
    setDateOpen(false);
  }

  const channels = report?.channels ?? [];
  const recent = report?.recent ?? [];

  return (
    <DashboardShell
      title="Ringkasan"
      actions={
        <button
          type="button"
          disabled={!report || recent.length === 0}
          onClick={() => {
            if (report) downloadCsv(report.recent, report.range);
          }}
          className="rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Unduh Laporan
        </button>
      }
      headerExtra={
        <div className="flex items-center gap-6">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => setTab(t.value)}
              className={cn(
                "relative pb-2 text-sm font-medium transition-colors",
                tab === t.value
                  ? "text-green-700"
                  : "text-slate-500 hover:text-slate-800"
              )}
            >
              {t.label}
              {tab === t.value && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-green-600" />
              )}
            </button>
          ))}
        </div>
      }
    >
      {/* Filters */}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="relative">
          <ChatCircleDots
            size={17}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500"
          />
          <select
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
            aria-label="Filter saluran"
            className="h-11 cursor-pointer appearance-none rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-9 text-sm font-medium text-slate-700 outline-none transition hover:bg-slate-100 focus:border-slate-300 focus:ring-2 focus:ring-slate-200"
          >
            <option value="">Semua Saluran</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label || providerLabel(c.provider)}
              </option>
            ))}
          </select>
          <CaretDown
            size={14}
            className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-500"
          />
        </div>

        <div className="relative" ref={dateRef}>
          <button
            type="button"
            onClick={openDatePopover}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
          >
            <CalendarBlank size={17} />
            {formatDayLabel(range.from)} - {formatDayLabel(range.to)}
            <CaretDown size={14} className="text-slate-500" />
          </button>

          {dateOpen && (
            <div className="absolute left-0 top-12 z-30 w-80 rounded-xl border border-slate-200 bg-white p-4 shadow-lg">
              <div className="flex flex-wrap gap-2">
                {[
                  { days: 7, label: "7 hari terakhir" },
                  { days: 30, label: "30 hari terakhir" },
                  { days: 90, label: "90 hari terakhir" },
                ].map((preset) => (
                  <button
                    key={preset.days}
                    type="button"
                    onClick={() => applyPreset(preset.days)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <label className="text-xs font-medium text-slate-600">
                  Dari
                  <input
                    type="date"
                    value={draftFrom}
                    max={draftTo || undefined}
                    onChange={(e) => setDraftFrom(e.target.value)}
                    className="mt-1 block h-9 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-800 outline-none focus:border-slate-300 focus:ring-2 focus:ring-slate-200"
                  />
                </label>
                <label className="text-xs font-medium text-slate-600">
                  Sampai
                  <input
                    type="date"
                    value={draftTo}
                    min={draftFrom || undefined}
                    onChange={(e) => setDraftTo(e.target.value)}
                    className="mt-1 block h-9 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-800 outline-none focus:border-slate-300 focus:ring-2 focus:ring-slate-200"
                  />
                </label>
              </div>
              {dateError && <p className="mt-2 text-xs text-red-600">{dateError}</p>}
              <button
                type="button"
                onClick={applyCustomRange}
                className="mt-4 h-9 w-full rounded-lg bg-green-600 text-sm font-semibold text-white hover:bg-green-700"
              >
                Terapkan
              </button>
            </div>
          )}
        </div>
      </div>

      {error && !report && (
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}

      {!report && loading && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <LoadingSkeleton rows={4} />
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <LoadingSkeleton rows={4} />
          </div>
        </div>
      )}

      {report && (
        <div className="space-y-5">
          {error && (
            <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </p>
          )}

          {/* New vs returning conversations */}
          <div className="grid gap-5 lg:grid-cols-2">
            <ReportCard
              title="Percakapan Baru"
              subtitle={
                <>
                  <span className="font-semibold text-slate-900">
                    {formatNumber(report.totals.newConversations)}
                  </span>{" "}
                  percakapan baru
                </>
              }
            >
              {report.totals.newConversations > 0 ? (
                <div className="overflow-x-auto">
                  <LineChart
                    points={report.daily.map((d) => ({
                      label: formatShortDay(d.date),
                      value: d.newConversations,
                    }))}
                  />
                </div>
              ) : (
                <NoData />
              )}
            </ReportCard>

            <ReportCard
              title="Pelanggan Kembali"
              subtitle={
                <>
                  <span className="font-semibold text-slate-900">
                    {formatNumber(report.totals.returningConversations)}
                  </span>{" "}
                  percakapan pelanggan kembali
                </>
              }
            >
              {report.totals.returningConversations > 0 ? (
                <div className="overflow-x-auto">
                  <LineChart
                    points={report.daily.map((d) => ({
                      label: formatShortDay(d.date),
                      value: d.returningConversations,
                    }))}
                    color="#8b5cf6"
                  />
                </div>
              ) : (
                <NoData />
              )}
            </ReportCard>
          </div>

          {/* Source, resolution, labels */}
          <div className="grid gap-5 lg:grid-cols-3">
            <ReportCard
              title="Sumber Percakapan"
              subtitle={
                <>
                  <span className="font-semibold text-slate-900">
                    {formatNumber(report.totals.conversations)}
                  </span>{" "}
                  total percakapan
                </>
              }
            >
              {report.sources.length > 0 ? (
                <PieChart
                  slices={report.sources.map((s, i) => ({
                    label: s.label,
                    value: s.count,
                    color: CHART_COLORS[i % CHART_COLORS.length] ?? "#64748b",
                  }))}
                />
              ) : (
                <NoData />
              )}
            </ReportCard>

            <ReportCard
              title="Tingkat Penyelesaian"
              subtitle={
                <>
                  <span className="font-semibold text-slate-900">
                    {formatNumber(report.totals.resolved)}
                  </span>{" "}
                  dari {formatNumber(report.totals.conversations)} percakapan selesai
                </>
              }
            >
              {report.totals.conversations > 0 ? (
                <div className="flex items-center justify-center py-2">
                  <div
                    className="relative h-44 w-44 rounded-full"
                    style={{
                      background: `conic-gradient(#22c55e 0deg ${
                        report.totals.resolutionRate * 3.6
                      }deg, #e2e8f0 ${report.totals.resolutionRate * 3.6}deg 360deg)`,
                    }}
                  >
                    <div className="absolute inset-4 flex flex-col items-center justify-center rounded-full bg-white">
                      <span className="text-3xl font-bold text-slate-900">
                        {report.totals.resolutionRate.toLocaleString("id-ID")}%
                      </span>
                      <span className="text-xs text-slate-500">selesai</span>
                    </div>
                  </div>
                </div>
              ) : (
                <NoData />
              )}
            </ReportCard>

            <ReportCard
              title="Label Percakapan"
              subtitle={
                <>
                  <span className="font-semibold text-slate-900">
                    {formatNumber(report.totals.labelCount)}
                  </span>{" "}
                  label terpasang
                </>
              }
            >
              {report.labels.length > 0 ? (
                <ul className="space-y-3 py-1">
                  {report.labels.map((label) => (
                    <li
                      key={label.name}
                      className="flex items-center justify-between gap-3 text-sm"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: label.color ?? "#94a3b8" }}
                        />
                        <span className="truncate text-slate-700">{label.name}</span>
                      </span>
                      <span className="font-semibold text-slate-900">
                        {formatNumber(label.count)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <NoData />
              )}
            </ReportCard>
          </div>

          {/* Monthly active customers + status */}
          <div className="grid gap-5 lg:grid-cols-2">
            <ReportCard
              title="Pelanggan Aktif Bulanan"
              subtitle={
                <>
                  <span className="font-semibold text-slate-900">
                    {formatNumber(report.mau[report.mau.length - 1]?.active ?? 0)}
                  </span>{" "}
                  pelanggan aktif bulan ini
                </>
              }
            >
              {report.mau.some((m) => m.active > 0) ? (
                <div className="overflow-x-auto">
                  <LineChart
                    points={report.mau.map((m) => ({
                      label: formatMonthLabel(m.month),
                      value: m.active,
                    }))}
                    color="#14b8a6"
                  />
                </div>
              ) : (
                <NoData />
              )}
            </ReportCard>

            <ReportCard
              title="Status Percakapan"
              subtitle={
                <>
                  <span className="font-semibold text-slate-900">
                    {formatNumber(report.totals.conversations)}
                  </span>{" "}
                  total percakapan
                </>
              }
            >
              {report.totals.conversations > 0 ? (
                <div className="space-y-4 py-3">
                  {report.statuses.map((s) => {
                    const meta = STATUS_META[s.status];
                    const pct =
                      report.totals.conversations > 0
                        ? (s.count / report.totals.conversations) * 100
                        : 0;
                    return (
                      <div key={s.status} className="flex items-center gap-3">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: meta.color }}
                        />
                        <span className="w-24 shrink-0 text-sm text-slate-600">
                          {meta.label}
                        </span>
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${pct}%`, background: meta.color }}
                          />
                        </div>
                        <span className="w-10 shrink-0 text-right text-sm font-semibold text-slate-900">
                          {formatNumber(s.count)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <NoData />
              )}
            </ReportCard>
          </div>

          {/* Performance strip */}
          <ReportCard title="Performa">
            <div className="grid grid-cols-2 gap-y-6 py-2 sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-slate-200">
              {[
                { label: "Total Pesan", value: formatNumber(report.performance.messages) },
                { label: "Balasan AI", value: formatNumber(report.performance.aiReplies) },
                {
                  label: "Balasan Manusia",
                  value: formatNumber(report.performance.humanReplies),
                },
                { label: "Pesanan Dibuat", value: formatNumber(report.performance.orders) },
                { label: "Nilai Pesanan", value: formatRupiah(report.performance.orderValue) },
              ].map((metric) => (
                <div key={metric.label} className="px-3 text-center">
                  <p className="text-2xl font-bold text-slate-900">{metric.value}</p>
                  <p className="mt-1 text-xs text-slate-500">{metric.label}</p>
                </div>
              ))}
            </div>
          </ReportCard>

          {/* Conversation list */}
          <ReportCard
            title="Daftar Percakapan"
            subtitle={
              <>
                <span className="font-semibold text-slate-900">
                  {formatNumber(report.totals.conversations)}
                </span>{" "}
                percakapan
                {report.totals.conversations > report.recent.length
                  ? `, menampilkan ${formatNumber(report.recent.length)} terbaru`
                  : ""}
              </>
            }
            action={
              <button
                type="button"
                disabled={recent.length === 0}
                onClick={() => downloadCsv(report.recent, report.range)}
                title="Unduh CSV"
                aria-label="Unduh CSV"
                className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <DownloadSimple size={18} />
              </button>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-left text-sm">
                <thead>
                  <tr className="bg-slate-50 text-xs font-semibold text-slate-700">
                    <th className="px-3 py-3">Pelanggan</th>
                    <th className="px-3 py-3">Platform</th>
                    <th className="px-3 py-3">Saluran</th>
                    <th className="px-3 py-3">Telepon</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3">Ditangani</th>
                    <th className="px-3 py-3">Pesan</th>
                    <th className="px-3 py-3">Dibuat</th>
                    <th className="px-3 py-3">Pesan Terakhir</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.length === 0 ? (
                    <tr>
                      <td colSpan={9}>
                        <NoData />
                      </td>
                    </tr>
                  ) : (
                    recent.map((r) => (
                      <tr
                        key={r.id}
                        className="border-b border-slate-100 last:border-0 hover:bg-slate-50"
                      >
                        <td className="max-w-[220px] px-3 py-3">
                          <Link
                            href={`/dashboard/inbox?c=${r.id}`}
                            className="block truncate font-medium text-slate-900 hover:text-green-700"
                          >
                            {r.customerName ?? r.phone}
                          </Link>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-slate-600">
                          {providerLabel(r.provider)}
                        </td>
                        <td className="max-w-[180px] truncate px-3 py-3 text-slate-600">
                          {r.channelLabel}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-slate-600">
                          {r.phone}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <BadgeStatus tone={STATUS_META[r.status].tone}>
                            {STATUS_META[r.status].label}
                          </BadgeStatus>
                        </td>
                        <td className="max-w-[180px] truncate px-3 py-3 text-slate-600">
                          {r.handler}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-slate-600">
                          {formatNumber(r.messageCount)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-slate-600">
                          {formatDateTime(r.createdAt)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-slate-600">
                          {formatDateTime(r.lastMessageAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </ReportCard>
        </div>
      )}
    </DashboardShell>
  );
}

export const getServerSideProps: GetServerSideProps = withAuth<Record<string, unknown>>(
  async () => ({ props: {} })
);

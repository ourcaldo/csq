// /dashboard/tickets - enterprise queue revamp (template 2026-12-24):
// FlushPage layout, hairline TelemetryStrip, underlined status tabs,
// full-width hairline table with separate No. Tiket column, plain-text
// status, icon-only secondary row actions, labeled primary resolve action,
// and slide-over detail drawer.
import { useMemo, useState } from "react";
import type { GetServerSideProps } from "next";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import {
  ChatCircleDots,
  Check,
  CheckCircle,
  Copy,
  Eye,
  LockSimple,
  MagnifyingGlass,
  Robot,
  X,
} from "@phosphor-icons/react";
import { withAuth } from "@attcos/core/lib/auth";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApi } from "@/hooks/use-api";
import type { ListResult, SupportTicket } from "@attcos/core/types/dashboard";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { StateNotice } from "@/components/dashboard/state-notice";
import { Pagination } from "@/components/dashboard/pagination";
import { TelemetryStrip } from "@/components/dashboard/telemetry-strip";
import { FlushPage } from "@/components/dashboard/flush-page";

const PAGE_SIZE = 20;

type TicketRow = SupportTicket & {
  createdByAgentName: string | null;
  resolvedByName: string | null;
};

type StatusFilter = "ALL" | "OPEN" | "RESOLVED";

const TABS: { key: StatusFilter; label: string }[] = [
  { key: "ALL", label: "Semua" },
  { key: "OPEN", label: "Terbuka" },
  { key: "RESOLVED", label: "Selesai" },
];

function formatDate(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

function statusLabel(status: string): string {
  return status === "RESOLVED" ? "Selesai" : "Terbuka";
}

function errMsg(e: unknown, fallback: string): string {
  return e instanceof ApiError || e instanceof Error ? e.message : fallback;
}

export default function TicketsPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const canManage = !!session?.user?.isOwner || !!session?.user?.permissions?.includes("tiket.kelola");

  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [search, setSearch] = useState("");
  const [closingId, setClosingId] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 2800);
  }

  const url = `/api/dashboard/tickets?page=${page}&pageSize=${PAGE_SIZE}`;
  const { data, loading, error, refresh } = useApi<ListResult<TicketRow>>(url);
  const tickets = useMemo(() => data?.items ?? [], [data]);

  // Status + search filter client-side over the current page (server
  // pagination is by createdAt only).
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets.filter((t) => {
      const okSt = statusFilter === "ALL" || t.status === statusFilter;
      const okQ =
        !q ||
        t.subject.toLowerCase().includes(q) ||
        t.body.toLowerCase().includes(q) ||
        (t.contactPhone ?? "").toLowerCase().includes(q);
      return okSt && okQ;
    });
  }, [tickets, statusFilter, search]);

  const total = data?.total ?? 0;
  const openCount = tickets.filter((t) => t.status === "OPEN").length;
  const resolvedCount = tickets.filter((t) => t.status === "RESOLVED").length;
  const detail = detailId ? tickets.find((t) => t.id === detailId) ?? null : null;

  function copyPhone(phone: string) {
    void navigator.clipboard.writeText(phone);
    showToast(`Nomor +${phone} disalin`);
  }

  async function closeTicket(t: TicketRow) {
    if (closingId) return;
    setClosingId(t.id);
    setPageError(null);
    try {
      await apiSend<SupportTicket>(`/api/dashboard/tickets/${t.id}`, "POST");
      showToast(`Tiket #${t.id.slice(0, 8).toUpperCase()} ditandai selesai`);
      refresh();
    } catch (e) {
      setPageError(errMsg(e, "Gagal menutup tiket."));
    } finally {
      setClosingId(null);
    }
  }

  return (
    <DashboardShell title="Tiket" flush>
      <FlushPage>
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Tiket</h1>
          <p className="mt-1 text-xs text-slate-500">
            Eskalasi dan tiket dukungan yang dibuat otomatis oleh agen AI dari percakapan pelanggan.
          </p>
        </div>

        <TelemetryStrip
          cells={[
            { label: "Total Tiket", value: String(total) },
            { label: "Terbuka", value: String(openCount), valueClass: "text-amber-600" },
            { label: "Selesai", value: String(resolvedCount), valueClass: "text-green-700" },
          ]}
        />

        {pageError && <StateNotice variant="error" message={pageError} className="mt-4" />}
        {error && <StateNotice variant="error" message={error} className="mt-4" />}

        {!loading && !error && !canManage && (
          <div className="mt-4 flex items-start gap-2.5 border border-slate-200 bg-white p-3.5 text-xs text-slate-600">
            <LockSimple size={16} weight="fill" className="mt-0.5 shrink-0 text-slate-400" />
            <div>
              <p className="font-semibold text-slate-800">Mode Pantau (Staf)</p>
              <p className="mt-0.5 text-slate-500">
                Anda dapat melihat rincian seluruh tiket pelanggan, namun hanya akun dengan peran{" "}
                <strong>Owner</strong> yang dapat menandai tiket selesai.
              </p>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200">
          <div className="flex gap-6">
            {TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.key);
                  setPage(1);
                }}
                className={
                  statusFilter === tab.key
                    ? "relative py-2.5 text-xs font-semibold text-slate-900 after:absolute after:inset-x-0 after:bottom-[-1px] after:h-0.5 after:bg-green-600"
                    : "relative py-2.5 text-xs font-medium text-slate-500 hover:text-slate-900"
                }
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="relative my-1">
            <MagnifyingGlass
              size={12}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari subjek, isi, atau nomor HP..."
              className="h-8 w-64 rounded-md border border-slate-300 bg-white pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-green-600 focus:outline-none"
            />
          </div>
        </div>

        {loading && <StateNotice variant="loading" message="Memuat tiket..." className="mt-4" />}

        {!loading && !error && (
          <>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <th className="py-3 pr-4">No. Tiket</th>
                    <th className="px-4 py-3">Tiket &amp; Pelanggan</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="hidden px-4 py-3 md:table-cell">Dibuat</th>
                    <th className="py-3 pl-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 border-b border-slate-200">
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                        Tidak ada tiket yang sesuai dengan filter.
                      </td>
                    </tr>
                  )}
                  {filtered.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50/80">
                      <td className="py-3.5 pr-4 font-mono text-xs font-bold text-slate-900">
                        #{t.id.slice(0, 8).toUpperCase()}
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="text-xs font-semibold leading-snug text-slate-900">
                          {t.subject}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-400">
                          {t.contactPhone ? `+${t.contactPhone}` : "-"}
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={
                            t.status === "RESOLVED"
                              ? "text-xs text-slate-400"
                              : "text-xs font-medium text-slate-900"
                          }
                        >
                          {statusLabel(t.status)}
                        </span>
                      </td>
                      <td className="hidden px-4 py-3.5 font-mono text-xs text-slate-500 md:table-cell">
                        {formatShortDate(t.createdAt)}
                      </td>
                      <td className="py-3.5 pl-4 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailId(t.id)}
                            aria-label="Detail"
                            title="Detail"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
                          >
                            <Eye size={15} />
                          </button>
                          {t.conversationId && (
                            <a
                              href={`/dashboard/inbox?c=${encodeURIComponent(t.conversationId)}`}
                              aria-label="Lihat chat"
                              title="Lihat chat"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
                            >
                              <ChatCircleDots size={15} />
                            </a>
                          )}
                          {canManage && t.status === "OPEN" && (
                            <button
                              type="button"
                              onClick={() => void closeTicket(t)}
                              disabled={closingId === t.id}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-green-600 px-2.5 text-xs font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
                            >
                              <Check size={12} weight="bold" />
                              {closingId === t.id ? "Menutup..." : "Selesaikan"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {total > 0 && (
              <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
            )}
          </>
        )}
      </FlushPage>

      {detail && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/30"
          style={{ animation: "tktFadeIn 0.15s ease-out" }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailId(null);
          }}
        >
          <style>{`@keyframes tktFadeIn { from { opacity: 0 } to { opacity: 1 } }
@keyframes tktSlideIn { from { transform: translateX(24px) } to { transform: translateX(0) } }`}</style>
          <div
            className="flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-2xl"
            style={{ animation: "tktSlideIn 0.18s cubic-bezier(0.16, 1, 0.3, 1)" }}
          >
            <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="font-mono text-xl font-semibold tracking-tight text-slate-900">
                  #{detail.id.slice(0, 8).toUpperCase()}
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-500">{statusLabel(detail.status)}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailId(null)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Tutup"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              <div>
                <h2 className="text-[19px] font-normal leading-snug tracking-[-0.01em] text-slate-900">
                  {detail.subject}
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Dibuat pada {formatDate(detail.createdAt)}
                </p>
              </div>

              <div className="border-t border-slate-200 pt-5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Detail Laporan
                </p>
                <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-700">
                  {detail.body}
                </p>
              </div>

              <dl className="border-t border-slate-200 text-xs">
                <div className="flex items-center justify-between gap-4 border-b border-slate-200 py-3">
                  <dt className="text-slate-500">Nomor pelanggan</dt>
                  <dd className="flex items-center gap-1.5 font-mono font-semibold text-slate-900">
                    {detail.contactPhone ? `+${detail.contactPhone}` : "-"}
                    {detail.contactPhone && (
                      <button
                        type="button"
                        onClick={() => copyPhone(detail.contactPhone ?? "")}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        title="Salin nomor"
                        aria-label="Salin nomor"
                      >
                        <Copy size={13} />
                      </button>
                    )}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 border-b border-slate-200 py-3">
                  <dt className="text-slate-500">Dibuat oleh agent</dt>
                  <dd className="flex items-center gap-1.5 font-semibold text-slate-900">
                    <Robot size={14} className="text-slate-400" />
                    {detail.createdByAgentName ?? detail.createdByAgentId ?? "Sistem"}
                  </dd>
                </div>
                {detail.status === "RESOLVED" ? (
                  <>
                    <div className="flex justify-between gap-4 border-b border-slate-200 py-3">
                      <dt className="text-slate-500">Diselesaikan oleh</dt>
                      <dd className="font-semibold text-slate-900">
                        {detail.resolvedByName ?? "Owner"}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4 border-b border-slate-200 py-3">
                      <dt className="text-slate-500">Diselesaikan pada</dt>
                      <dd className="font-semibold tabular-nums text-slate-900">
                        {formatDate(detail.resolvedAt)}
                      </dd>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between gap-4 border-b border-slate-200 py-3">
                    <dt className="text-slate-500">Status</dt>
                    <dd className="font-semibold text-slate-900">Menunggu tindak lanjut</dd>
                  </div>
                )}
              </dl>

              {detail.status === "RESOLVED" && (
                <div className="-mx-6 flex gap-2.5 border-y border-green-200 bg-green-50/70 px-6 py-3 text-xs text-green-800">
                  <CheckCircle size={16} weight="fill" className="mt-0.5 shrink-0 text-green-600" />
                  <div>
                    <strong className="block text-green-900">Tiket telah diselesaikan</strong>
                    Ditutup oleh {detail.resolvedByName ?? "Owner"} pada{" "}
                    {formatDate(detail.resolvedAt)}.
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/60 px-6 py-4">
              {detail.conversationId ? (
                <button
                  type="button"
                  onClick={() =>
                    router.push(`/dashboard/inbox?c=${encodeURIComponent(detail.conversationId ?? "")}`)
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <ChatCircleDots size={15} /> Buka Percakapan
                </button>
              ) : (
                <span className="text-xs text-slate-400">Tidak ada percakapan tertaut</span>
              )}
              {canManage && detail.status === "OPEN" ? (
                <button
                  type="button"
                  onClick={() => void closeTicket(detail)}
                  disabled={closingId === detail.id}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-green-600 px-3.5 text-xs font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
                >
                  <Check size={12} weight="bold" /> Tandai Selesai
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setDetailId(null)}
                  className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Tutup
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2.5 text-xs font-medium text-white shadow-lg">
          <CheckCircle size={14} weight="fill" className="text-green-400" />
          {toast}
        </div>
      )}
    </DashboardShell>
  );
}

export const getServerSideProps: GetServerSideProps = withAuth<Record<string, unknown>>(
  // STAFF can read tickets (FEA-3); closing is OWNER-only in the API.
  async () => ({ props: {} })
);

import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { GetServerSideProps } from "next";
import { useSession } from "next-auth/react";
import {
  ArrowsClockwise,
  CaretLeft,
  CaretRight,
  CheckCircle,
  Eye,
  FunnelSimple,
  LockSimple,
  Notepad,
  PaperPlaneTilt,
  PencilSimple,
  Plus,
  Sparkle,
  Trash,
  Warning,
  WhatsappLogo,
  X,
} from "@phosphor-icons/react";
import { withAuth } from "@attcos/core/lib/auth";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApi } from "@/hooks/use-api";
import type {
  MessageTemplate,
  MetaTemplateTarget,
} from "@attcos/core/lib/message-templates";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";
import { cn } from "@attcos/ui/lib/utils";

// Template Pesan - table layout matching the broadcast template list
// (2026-12-23): toolbar with kind/channel filters, search, Sync and add
// actions; table with channel names instead of raw WABA IDs; pagination;
// existing drawers for internal quick messages, Meta create, and delete.

type SystemKey = { key: string; label: string; description: string };
type ListResult = {
  items: MessageTemplate[];
  systemKeys: SystemKey[];
  metaTargets: MetaTemplateTarget[];
};
type SyncSource = {
  channelId: string;
  label: string;
  wabaId: string | null;
  synced: number;
  error?: string;
};
type SyncResult = {
  synced: number;
  wabaCount: number;
  errors: string[];
  sources: SyncSource[];
};

function metaStatusTone(status?: string): string {
  if (status === "APPROVED") return "border-green-200/70 bg-green-50 text-green-700";
  if (status === "REJECTED" || status === "DISABLED" || status === "PAUSED") {
    return "border-red-200/70 bg-red-50 text-red-700";
  }
  return "border-amber-200/70 bg-amber-50 text-amber-700";
}

function errMsg(e: unknown, fallback: string): string {
  return e instanceof ApiError || e instanceof Error ? e.message : fallback;
}

function templateDisplayName(t: MessageTemplate): string {
  return t.kind === "META" ? t.metaName ?? t.label : t.label;
}

function formatSyncTime(iso?: string): string {
  if (!iso) return "-";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}

type TemplateFilters = {
  search: string;
  channelId: string;
  wabaId: string;
  category: string;
  status: string;
  format: string;
};

const EMPTY_FILTERS: TemplateFilters = {
  search: "",
  channelId: "all",
  wabaId: "all",
  category: "all",
  status: "all",
  format: "all",
};

const META_EDITABLE_STATUSES = ["APPROVED", "REJECTED", "PAUSED"];

export default function TemplatesPage() {
  const { data: session } = useSession();
  const canManage = !!session?.user?.isOwner || !!session?.user?.permissions?.includes("template.kelola");

  const { data, loading, error, refresh } = useApi<ListResult>("/api/dashboard/templates");
  const templates = useMemo(() => data?.items ?? [], [data]);
  const systemKeys = data?.systemKeys ?? [];
  const metaTargets = useMemo(() => data?.metaTargets ?? [], [data]);
  const wabaLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const target of metaTargets) {
      const prev = map.get(target.wabaId);
      map.set(target.wabaId, prev ? `${prev}, ${target.label}` : target.label);
    }
    for (const t of templates) {
      if (t.kind === "META" && t.metaWabaId && !map.has(t.metaWabaId)) {
        map.set(t.metaWabaId, "");
      }
    }
    return map;
  }, [metaTargets, templates]);
  const wabaOptions = useMemo(
    () => [...wabaLabels.entries()].map(([wabaId, label]) => ({ wabaId, label })),
    [wabaLabels]
  );

  // ── View state ──
  const [filters, setFilters] = useState<TemplateFilters>(EMPTY_FILTERS);
  const [draftFilters, setDraftFilters] = useState<TemplateFilters>(EMPTY_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 100;

  const activeFilterCount = [
    filters.search.trim() !== "",
    filters.channelId !== "all",
    filters.wabaId !== "all",
    filters.category !== "all",
    filters.status !== "all",
    filters.format !== "all",
  ].filter(Boolean).length;

  const filtered = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    const channelTarget =
      filters.channelId !== "all"
        ? metaTargets.find((t) => t.channelId === filters.channelId)
        : undefined;
    return templates.filter((t) => {
      const isMeta = t.kind === "META";
      if (filters.format === "Teks" && isMeta) return false;
      if (filters.format === "Standard" && !isMeta) return false;
      if (filters.channelId !== "all") {
        if (!isMeta || !channelTarget || t.metaWabaId !== channelTarget.wabaId) return false;
      }
      if (filters.wabaId !== "all") {
        if (!isMeta || t.metaWabaId !== filters.wabaId) return false;
      }
      if (filters.category !== "all") {
        if (!isMeta || (t.metaCategory ?? "").toUpperCase() !== filters.category) return false;
      }
      if (filters.status !== "all") {
        if (filters.status === "Aktif") {
          if (isMeta) return false;
        } else if (!isMeta || t.metaStatus !== filters.status) {
          return false;
        }
      }
      if (q) {
        const name = isMeta ? `${t.metaName ?? ""} ${t.label}` : t.label;
        if (!name.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [templates, filters, metaTargets]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  // ── Drawer state ──
  const [drawer, setDrawer] = useState<"form" | null>(null);
  const [editing, setEditing] = useState<MessageTemplate | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncReport, setSyncReport] = useState<SyncResult | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Detail, filter, and Meta edit state
  const [detailTarget, setDetailTarget] = useState<MessageTemplate | null>(null);
  const [metaEditTarget, setMetaEditTarget] = useState<MessageTemplate | null>(null);
  const [metaEditBody, setMetaEditBody] = useState("");
  const [metaEditError, setMetaEditError] = useState<string | null>(null);
  const [metaEditBusy, setMetaEditBusy] = useState(false);

  function openFilter() {
    setDraftFilters(filters);
    setFilterOpen(true);
  }

  function applyFilter(e: FormEvent) {
    e.preventDefault();
    setFilters(draftFilters);
    setFilterOpen(false);
    setPage(1);
  }

  // Meta create-template drawer state
  const [metaOpen, setMetaOpen] = useState(false);
  const [metaChannelId, setMetaChannelId] = useState("");
  const [metaName, setMetaName] = useState("");
  const [metaLanguage, setMetaLanguage] = useState("id");
  const [metaCategory, setMetaCategory] = useState<"UTILITY" | "MARKETING" | "AUTHENTICATION">("UTILITY");
  const [metaBody, setMetaBody] = useState("");
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaBusy, setMetaBusy] = useState(false);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 2800);
  }

  async function syncMeta() {
    setSyncing(true);
    setSyncError(null);
    setSyncReport(null);
    try {
      const result = await apiSend<SyncResult>("/api/dashboard/templates/sync", "POST");
      setSyncReport(result);
      refresh();
      showToast(
        `Template Meta disinkronkan (${result.synced} template dari ${result.wabaCount} saluran)`
      );
    } catch (e) {
      setSyncError(errMsg(e, "Gagal sinkron template Meta."));
    } finally {
      setSyncing(false);
    }
  }

  // Form state (internal quick message / ATTCos only)
  const [keyOption, setKeyOption] = useState("custom");
  const [customKey, setCustomKey] = useState("");
  const [label, setLabel] = useState("");
  const [body, setBody] = useState("");

  const selectedSys = systemKeys.find((k) => `sys:${k.key}` === keyOption);
  const usedKeys = templates
    .filter((t) => t.kind === "ATTCos" && t.id !== editing?.id)
    .map((t) => t.key);

  function openForm(t: MessageTemplate | null) {
    if (t && t.kind !== "ATTCos") return;
    setEditing(t);
    setDrawerError(null);
    if (t) {
      setLabel(t.label);
      setBody(t.body ?? "");
      const sys = systemKeys.some((k) => k.key === t.key);
      setKeyOption(sys ? `sys:${t.key}` : "custom");
      setCustomKey(t.key);
    } else {
      setKeyOption("custom");
      setCustomKey("");
      setLabel("");
      setBody("");
    }
    setDrawer("form");
  }

  // ── Delete state ──
  const [delTarget, setDelTarget] = useState<MessageTemplate | null>(null);

  function askDelete(t: MessageTemplate) {
    setDelTarget(t);
    setDrawerError(null);
  }

  async function confirmDelete() {
    if (!delTarget) return;
    setBusy(true);
    setDrawerError(null);
    try {
      await apiSend(`/api/dashboard/templates?id=${delTarget.id}`, "DELETE");
      setDelTarget(null);
      refresh();
      showToast(`Template "${templateDisplayName(delTarget)}" dihapus`);
    } catch (e) {
      setDrawerError(errMsg(e, "Gagal menghapus template."));
    } finally {
      setBusy(false);
    }
  }

  function openEdit(t: MessageTemplate) {
    if (t.kind === "META") {
      setMetaEditTarget(t);
      setMetaEditBody(t.body ?? "");
      setMetaEditError(null);
      return;
    }
    openForm(t);
  }

  async function onSaveMetaEdit(e: FormEvent) {
    e.preventDefault();
    if (!metaEditTarget) return;
    setMetaEditError(null);
    if (!metaEditBody.trim()) {
      setMetaEditError("Isi pesan wajib diisi.");
      return;
    }
    if (metaEditBody.includes("{{")) {
      setMetaEditError("Variabel {{1}} belum didukung di form ini. Edit di WhatsApp Manager.");
      return;
    }
    setMetaEditBusy(true);
    try {
      await apiSend("/api/dashboard/templates/meta", "PUT", {
        id: metaEditTarget.id,
        body: metaEditBody.trim(),
      });
      setMetaEditTarget(null);
      refresh();
      showToast("Perubahan template Meta dikirim");
    } catch (e) {
      setMetaEditError(errMsg(e, "Gagal mengubah template Meta."));
    } finally {
      setMetaEditBusy(false);
    }
  }

  function resolveKey(): string {
    if (keyOption === "custom") return customKey.trim();
    return keyOption.startsWith("sys:") ? keyOption.slice(4) : keyOption;
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setDrawerError(null);
    const key = resolveKey();
    if (!key) {
      setDrawerError("Key template wajib diisi.");
      return;
    }
    if (keyOption === "custom" && !/^[a-z0-9_]+$/.test(key)) {
      setDrawerError("Nama fungsi hanya boleh menggunakan huruf kecil, angka, dan underscore (_).");
      return;
    }
    if (!body.trim()) {
      setDrawerError("Isi pesan wajib diisi.");
      return;
    }
    const dup = templates.find(
      (t) => t.key === key && t.kind === "ATTCos" && t.id !== editing?.id
    );
    if (dup) {
      setDrawerError("Template dengan fungsi yang sama sudah ada.");
      return;
    }
    setBusy(true);
    try {
      const payload = {
        key,
        label: label.trim(),
        kind: "ATTCos" as const,
        body: body.trim(),
      };
      if (editing) {
        // Replace-list semantics on the API: PUT receives ATTCos entries only;
        // the server preserves META entries owned by Meta sync.
        const nextAttcos = templates
          .filter((t) => t.kind === "ATTCos")
          .filter((t) => !(t.key === payload.key && t.id !== editing.id))
          .map((t) => (t.id === editing.id ? { ...t, ...payload } : t));
        await apiSend("/api/dashboard/templates", "PUT", nextAttcos);
        showToast("Perubahan template disimpan");
      } else {
        await apiSend("/api/dashboard/templates", "POST", payload);
        showToast("Quick message ditambahkan");
      }
      setDrawer(null);
      refresh();
    } catch (e) {
      setDrawerError(errMsg(e, "Gagal menyimpan template."));
    } finally {
      setBusy(false);
    }
  }

  function openMetaForm() {
    setMetaChannelId(metaTargets.length === 1 ? metaTargets[0].channelId : "");
    setMetaName("");
    setMetaLanguage("id");
    setMetaCategory("UTILITY");
    setMetaBody("");
    setMetaError(null);
    setMetaOpen(true);
  }

  function setMetaCategorySafe(value: string) {
    if (value === "UTILITY" || value === "MARKETING" || value === "AUTHENTICATION") {
      setMetaCategory(value);
    }
  }

  async function onCreateMeta(e: FormEvent) {
    e.preventDefault();
    setMetaError(null);
    if (!metaChannelId) {
      setMetaError(
        metaTargets.length === 0
          ? "Belum ada saluran Cloud API terhubung."
          : "Pilih saluran tujuan."
      );
      return;
    }
    const name = metaName.trim();
    if (!/^[a-z0-9_]+$/.test(name)) {
      setMetaError("Nama template hanya boleh huruf kecil, angka, dan underscore (_).");
      return;
    }
    if (!metaBody.trim()) {
      setMetaError("Isi pesan wajib diisi.");
      return;
    }
    if (metaBody.includes("{{")) {
      setMetaError("Variabel {{1}} belum didukung di form ini. Buat di WhatsApp Manager.");
      return;
    }
    const target = metaTargets.find((t) => t.channelId === metaChannelId);
    setMetaBusy(true);
    try {
      await apiSend("/api/dashboard/templates/meta", "POST", {
        channelId: metaChannelId,
        name,
        language: metaLanguage,
        category: metaCategory,
        body: metaBody.trim(),
      });
      setMetaOpen(false);
      refresh();
      showToast(
        `Template Meta dikirim ke ${target?.label ?? "Meta"} (menunggu persetujuan)`
      );
    } catch (e) {
      setMetaError(errMsg(e, "Gagal membuat template Meta."));
    } finally {
      setMetaBusy(false);
    }
  }

  const metaEditSourceLabel = metaEditTarget?.metaWabaId
    ? wabaLabels.get(metaEditTarget.metaWabaId) ?? ""
    : "";
  const metaEditEditable =
    !!metaEditTarget &&
    META_EDITABLE_STATUSES.includes(metaEditTarget.metaStatus ?? "");

  return (
    <DashboardShell
      title="Template Pesan"
      description="Kelola quick message internal dan template Meta yang disinkronkan dari saluran WhatsApp Business."
    >
      {error && <p className="mb-4 text-sm text-destructive">{error}</p>}
      {syncError && (
        <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-medium text-amber-800">
          {syncError}
        </p>
      )}
      {syncReport && (
        <div className="mb-4 rounded-xl border border-slate-200 bg-white p-3.5 text-xs shadow-xs">
          <p className="font-semibold text-slate-800">
            Hasil sync Meta: {syncReport.synced} template dari {syncReport.wabaCount} saluran
          </p>
          <ul className="mt-2 space-y-1">
            {syncReport.sources.map((source) => (
              <li
                key={source.channelId}
                className="flex flex-wrap items-center gap-1.5 text-slate-600"
              >
                <span className="font-medium text-slate-800">{source.label}</span>
                {source.error ? (
                  <span className="text-red-600">Gagal: {source.error}</span>
                ) : (
                  <span>{source.synced} template</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {loading && <LoadingSkeleton rows={3} />}

      {/* Staff read-only notice */}
      {!loading && !canManage && (
        <div className="mb-5 flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 text-xs text-slate-600 shadow-xs">
          <LockSimple size={16} weight="fill" className="mt-0.5 shrink-0 text-slate-400" />
          <div>
            <p className="font-semibold text-slate-800">Mode Baca Saja (Staf)</p>
            <p className="mt-0.5 text-slate-500">
              Hanya akun dengan peran <strong>Owner</strong> yang dapat membuat,
              mengubah, atau menghapus template pesan.
            </p>
          </div>
        </div>
      )}

      {!loading && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs">
          {/* Toolbar */}
          <div className="flex flex-col justify-between gap-3 border-b border-slate-100 p-4 xl:flex-row xl:items-center">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openFilter}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-50"
              >
                <FunnelSimple size={14} weight="bold" />
                <span>Filter</span>
                {activeFilterCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-green-600 px-1 text-[10px] font-semibold text-white">
                    {activeFilterCount}
                  </span>
                )}
              </button>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setFilters(EMPTY_FILTERS);
                    setPage(1);
                  }}
                  className="text-xs font-medium text-slate-500 transition hover:text-slate-800"
                >
                  Hapus filter
                </button>
              )}
            </div>
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void syncMeta()}
                  disabled={syncing}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <ArrowsClockwise size={14} weight="bold" className={syncing ? "animate-spin" : ""} />
                  <span>{syncing ? "Menyinkronkan..." : "Sync"}</span>
                </button>
                <button
                  onClick={() => openForm(null)}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <Plus size={14} weight="bold" />
                  <span>Tambah Quick Message</span>
                </button>
                <button
                  onClick={openMetaForm}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-green-600 px-3.5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-700 active:scale-[0.99]"
                >
                  <PaperPlaneTilt size={14} weight="bold" />
                  <span>Tambah Template</span>
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-600 [&>th]:whitespace-nowrap">
                  <th className="px-4 py-3">Nama Template</th>
                  <th className="px-4 py-3">Tipe Template</th>
                  <th className="px-4 py-3">Format</th>
                  <th className="px-4 py-3">Saluran</th>
                  <th className="px-4 py-3">Bahasa</th>
                  <th className="px-4 py-3">Kategori</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px] text-slate-700">
                {paged.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-14 text-center">
                      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                        <Notepad size={20} />
                      </div>
                      <p className="mt-3 text-sm font-semibold text-slate-900">
                        Tidak ada template ditemukan
                      </p>
                      <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
                        Tambahkan quick message internal, atau klik Sync untuk menarik
                        template dari saluran WhatsApp Business.
                      </p>
                    </td>
                  </tr>
                )}
                {paged.map((t) => {
                  const sys = systemKeys.find((k) => k.key === t.key);
                  const isMeta = t.kind === "META";
                  const sourceLabel = t.metaWabaId ? wabaLabels.get(t.metaWabaId) ?? "" : "";
                  return (
                    <tr key={t.id} className="align-middle transition hover:bg-slate-50/60">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-slate-900">{templateDisplayName(t)}</p>
                          {sys && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                              <Sparkle size={10} weight="fill" /> Sistem
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            "inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                            isMeta
                              ? "border-blue-200/70 bg-blue-50 text-blue-700"
                              : "border-green-200/70 bg-green-50 text-green-700"
                          )}
                        >
                          {isMeta ? "Meta" : "ATTCos"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {isMeta ? "Standard" : "Teks"}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {isMeta ? sourceLabel || "-" : "-"}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {isMeta ? t.metaLanguage ?? "id" : "-"}
                      </td>
                      <td className="px-4 py-3 text-xs uppercase text-slate-600">
                        {isMeta ? t.metaCategory ?? "-" : "-"}
                      </td>
                      <td className="px-4 py-3">
                        {isMeta && t.metaStatus ? (
                          <span
                            className={cn(
                              "inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                              metaStatusTone(t.metaStatus)
                            )}
                          >
                            {t.metaStatus}
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full border border-green-200/70 bg-green-50 px-2.5 py-0.5 text-[11px] font-semibold text-green-700">
                            Aktif
                          </span>
                        )}
                        {isMeta && t.metaRejectedReason && t.metaRejectedReason !== "NONE" && (
                          <p className="mt-1 max-w-[180px] text-[10px] text-red-600">
                            {t.metaRejectedReason}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailTarget(t)}
                            title="Lihat detail"
                            aria-label="Lihat detail"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
                          >
                            <Eye size={14} />
                          </button>
                          {canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEdit(t)}
                                title="Edit template"
                                aria-label="Edit template"
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-amber-200 bg-white text-amber-600 transition hover:bg-amber-50"
                              >
                                <PencilSimple size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => askDelete(t)}
                                title="Hapus template"
                                aria-label="Hapus template"
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-white text-red-600 transition hover:bg-red-50"
                              >
                                <Trash size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage(Math.max(1, safePage - 1))}
                disabled={safePage <= 1}
                aria-label="Halaman sebelumnya"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <CaretLeft size={14} />
              </button>
              <span>
                Halaman <strong className="text-slate-800">{safePage}</strong> dari {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                disabled={safePage >= totalPages}
                aria-label="Halaman berikutnya"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <CaretRight size={14} />
              </button>
            </div>
            <div className="flex items-center gap-4">
              <span>Item per halaman: {pageSize} baris</span>
              <span>Total: {filtered.length}</span>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════ Form Drawer ═══════════ */}
      <Drawer
        open={drawer === "form"}
        onClose={() => setDrawer(null)}
        title={editing ? "Edit Quick Message" : "Tambah Quick Message"}
        subtitle={editing ? editing.label : "Template internal untuk teks bebas dalam window 24 jam"}
      >
        <form className="flex flex-1 flex-col overflow-hidden" onSubmit={onSave}>
          <div className="flex-1 space-y-4 overflow-y-auto p-6">
            {drawerError && <FormError msg={drawerError} />}

            {/* Fungsi template */}
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Fungsi Template</label>
              <select
                value={keyOption}
                onChange={(e) => setKeyOption(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
              >
                {systemKeys.map((k) => (
                  <option
                    key={k.key}
                    value={`sys:${k.key}`}
                    disabled={usedKeys.includes(k.key) && `sys:${k.key}` !== keyOption}
                  >
                    {k.label}
                  </option>
                ))}
                <option value="custom">Lainnya (buat fungsi sendiri)</option>
              </select>
              {selectedSys && (
                <p className="mt-1.5 rounded-lg bg-slate-50 p-2 text-xs text-slate-500">
                  {selectedSys.description}
                </p>
              )}
              {keyOption === "custom" && (
                <div className="mt-2">
                  <label className="mb-1 block text-[11px] font-medium text-slate-500">
                    Identifier / Key Unik
                  </label>
                  <input
                    value={customKey}
                    onChange={(e) => setCustomKey(e.target.value)}
                    placeholder="mis. promo_akhir_pekan"
                    pattern="[a-z0-9_]+"
                    title="huruf kecil, angka, underscore"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                  />
                </div>
              )}
            </div>

            {/* Nama label */}
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Nama Tampilan</label>
              <input
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Mis. Pesan penutup sesi"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-400 focus:outline-none"
              />
            </div>

            {/* ATTCos body */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700">Isi Pesan</label>
                <span className="font-mono text-[11px] tabular-nums text-slate-400">
                  {body.length} karakter
                </span>
              </div>
              <textarea
                required
                rows={4}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Teks pesan yang dikirim ke pelanggan…"
                className="w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-400 focus:outline-none"
              />
            </div>

            {/* Live bubble preview */}
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70">
              <div className="flex items-center justify-between border-b border-slate-200/80 px-3.5 py-2 text-[11px] font-medium text-slate-500">
                <span className="flex items-center gap-1.5">
                  <WhatsappLogo size={13} weight="fill" className="text-green-600" /> Pratinjau Tampilan
                </span>
                <span className="font-mono text-[10px] text-slate-400">Quick Message - 24 Jam</span>
              </div>
              <div className="p-3.5">
                <div className="ml-auto max-w-[90%] whitespace-pre-line rounded-xl rounded-tr-xs border border-green-200 bg-green-50 p-3 text-xs leading-relaxed text-slate-800 shadow-xs">
                  {body.trim() || "Pratinjau isi pesan internal akan tampil di sini..."}
                </div>
              </div>
            </div>
          </div>
          <DrawerFooter>
            <button
              type="button"
              onClick={() => setDrawer(null)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-green-700 disabled:opacity-50"
            >
              <CheckCircle size={14} /> {busy ? "Menyimpan..." : "Simpan Template"}
            </button>
          </DrawerFooter>
        </form>
      </Drawer>

      {/* ═══════════ Meta Create Drawer ═══════════ */}
      <Drawer
        open={metaOpen}
        onClose={() => setMetaOpen(false)}
        title="Tambah Template Meta"
        subtitle="Dikirim ke Meta untuk ditinjau (status PENDING sampai disetujui)"
      >
        <form className="flex flex-1 flex-col overflow-hidden" onSubmit={onCreateMeta}>
          <div className="flex-1 space-y-4 overflow-y-auto p-6">
            {metaError && <FormError msg={metaError} />}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Saluran Tujuan
              </label>
              {metaTargets.length === 0 ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Belum ada saluran WhatsApp Cloud API terhubung. Hubungkan saluran dulu di
                  halaman Saluran.
                </p>
              ) : (
                <select
                  required
                  value={metaChannelId}
                  onChange={(e) => setMetaChannelId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="" disabled>
                    Pilih saluran...
                  </option>
                  {metaTargets.map((target) => (
                    <option key={target.channelId} value={target.channelId}>
                      {target.label}
                    </option>
                  ))}
                </select>
              )}
              <p className="mt-1 text-[11px] text-slate-500">
                Template dibuat di saluran WhatsApp yang dipilih. Template dari saluran lain
                tidak otomatis ikut terbuat.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Nama Template
              </label>
              <input
                required
                value={metaName}
                onChange={(e) => setMetaName(e.target.value)}
                placeholder="mis. konfirmasi_pesanan"
                pattern="[a-z0-9_]+"
                title="huruf kecil, angka, underscore"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Huruf kecil, angka, underscore. Unik per bahasa di akun WhatsApp Business.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Bahasa</label>
                <select
                  value={metaLanguage}
                  onChange={(e) => setMetaLanguage(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="id">Indonesia (id)</option>
                  <option value="en_US">English (en_US)</option>
                  <option value="en_GB">English (en_GB)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Kategori</label>
                <select
                  value={metaCategory}
                  onChange={(e) => setMetaCategorySafe(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="UTILITY">Utility</option>
                  <option value="MARKETING">Marketing</option>
                  <option value="AUTHENTICATION">Authentication</option>
                </select>
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700">Isi Pesan</label>
                <span className="font-mono text-[11px] tabular-nums text-slate-400">
                  {metaBody.length} karakter
                </span>
              </div>
              <textarea
                required
                rows={5}
                value={metaBody}
                onChange={(e) => setMetaBody(e.target.value)}
                placeholder="Tulis pesan template tanpa variabel..."
                className="w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-400 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Variabel {"{{1}}"} belum didukung di form ini. Template tanpa variabel langsung bisa
                ditinjau Meta.
              </p>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70">
              <div className="flex items-center justify-between border-b border-slate-200/80 px-3.5 py-2 text-[11px] font-medium text-slate-500">
                <span className="flex items-center gap-1.5">
                  <WhatsappLogo size={13} weight="fill" className="text-green-600" /> Pratinjau
                  Tampilan
                </span>
                <span className="font-mono text-[10px] text-slate-400">Meta Template</span>
              </div>
              <div className="p-3.5">
                <div className="ml-auto max-w-[90%] whitespace-pre-line rounded-xl rounded-tr-xs border border-green-200 bg-green-50 p-3 text-xs leading-relaxed text-slate-800 shadow-xs">
                  {metaBody.trim() || "Pratinjau isi template Meta akan tampil di sini..."}
                </div>
              </div>
            </div>
          </div>
          <DrawerFooter>
            <button
              type="button"
              onClick={() => setMetaOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={metaBusy || metaTargets.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-green-700 disabled:opacity-50"
            >
              <CheckCircle size={14} /> {metaBusy ? "Mengirim..." : "Kirim ke Meta"}
            </button>
          </DrawerFooter>
        </form>
      </Drawer>

      {/* ═══════════ Meta Edit Drawer ═══════════ */}
      <Drawer
        open={!!metaEditTarget}
        onClose={() => setMetaEditTarget(null)}
        title="Edit Template Meta"
        subtitle={
          metaEditTarget
            ? `${templateDisplayName(metaEditTarget)} (${metaEditTarget.metaLanguage ?? "id"})`
            : undefined
        }
      >
        {metaEditTarget && (
          <form className="flex flex-1 flex-col overflow-hidden" onSubmit={onSaveMetaEdit}>
            <div className="flex-1 space-y-4 overflow-y-auto p-6">
              {metaEditError && <FormError msg={metaEditError} />}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div>
                  <dt className="text-slate-500">Saluran</dt>
                  <dd className="mt-0.5 font-medium text-slate-800">
                    {metaEditSourceLabel || "-"}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Status</dt>
                  <dd className="mt-0.5 font-medium text-slate-800">
                    {metaEditTarget.metaStatus ?? "-"}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Kategori</dt>
                  <dd className="mt-0.5 font-medium text-slate-800">
                    {metaEditTarget.metaCategory ?? "-"}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Bahasa</dt>
                  <dd className="mt-0.5 font-mono font-medium text-slate-800">
                    {metaEditTarget.metaLanguage ?? "id"}
                  </dd>
                </div>
              </dl>
              {!metaEditEditable && (
                <p className="text-xs leading-relaxed text-amber-700">
                  Template ini tidak dapat diedit. Hanya template berstatus APPROVED, REJECTED,
                  atau PAUSED yang dapat diedit di Meta.
                </p>
              )}
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="block text-xs font-medium text-slate-700">Isi Pesan</label>
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">
                    {metaEditBody.length} karakter
                  </span>
                </div>
                <textarea
                  rows={5}
                  value={metaEditBody}
                  onChange={(e) => setMetaEditBody(e.target.value)}
                  className="w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-400 focus:outline-none"
                />
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                  Perubahan dikirim ke Meta untuk ditinjau. Komponen lain di luar isi pesan
                  dipertahankan. Variabel {"{{1}}"} belum didukung di form ini.
                </p>
              </div>
            </div>
            <DrawerFooter>
              <button
                type="button"
                onClick={() => setMetaEditTarget(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={metaEditBusy || !metaEditEditable}
                className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-green-700 disabled:opacity-50"
              >
                <CheckCircle size={14} /> {metaEditBusy ? "Mengirim..." : "Simpan Perubahan"}
              </button>
            </DrawerFooter>
          </form>
        )}
      </Drawer>

      {/* ═══════════ Filter Modal ═══════════ */}
      <Modal
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        title="Filter Template"
        maxWidth="max-w-lg"
      >
        <form className="flex flex-1 flex-col overflow-hidden" onSubmit={applyFilter}>
          <div className="flex-1 space-y-4 overflow-y-auto p-6">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Cari Nama Template
              </label>
              <input
                value={draftFilters.search}
                onChange={(e) =>
                  setDraftFilters((prev) => ({ ...prev, search: e.target.value }))
                }
                placeholder="Cari nama template..."
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Saluran / Inbox
                </label>
                <select
                  value={draftFilters.channelId}
                  onChange={(e) =>
                    setDraftFilters((prev) => ({ ...prev, channelId: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="all">Semua Saluran</option>
                  {metaTargets.map((target) => (
                    <option key={target.channelId} value={target.channelId}>
                      {target.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">WABA</label>
                <select
                  value={draftFilters.wabaId}
                  onChange={(e) =>
                    setDraftFilters((prev) => ({ ...prev, wabaId: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="all">Semua WABA</option>
                  {wabaOptions.map((option) => (
                    <option key={option.wabaId} value={option.wabaId}>
                      {option.label || "Saluran tidak terhubung"}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Kategori</label>
                <select
                  value={draftFilters.category}
                  onChange={(e) =>
                    setDraftFilters((prev) => ({ ...prev, category: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="all">Semua Kategori</option>
                  <option value="UTILITY">Utility</option>
                  <option value="MARKETING">Marketing</option>
                  <option value="AUTHENTICATION">Authentication</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Status</label>
                <select
                  value={draftFilters.status}
                  onChange={(e) =>
                    setDraftFilters((prev) => ({ ...prev, status: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="all">Semua Status</option>
                  <option value="Aktif">Aktif (Internal)</option>
                  <option value="APPROVED">Approved</option>
                  <option value="PENDING">Pending</option>
                  <option value="REJECTED">Rejected</option>
                  <option value="PAUSED">Paused</option>
                  <option value="DISABLED">Disabled</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">Format</label>
                <select
                  value={draftFilters.format}
                  onChange={(e) =>
                    setDraftFilters((prev) => ({ ...prev, format: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                >
                  <option value="all">Semua Format</option>
                  <option value="Teks">Teks (Quick Message)</option>
                  <option value="Standard">Standard (Meta)</option>
                </select>
              </div>
            </div>
          </div>
          <ModalFooter>
            <button
              type="button"
              onClick={() => setDraftFilters(EMPTY_FILTERS)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Atur Ulang
            </button>
            <button
              type="submit"
              className="rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-green-700"
            >
              Terapkan
            </button>
          </ModalFooter>
        </form>
      </Modal>

      {/* ═══════════ Detail Modal ═══════════ */}
      <Modal
        open={!!detailTarget}
        onClose={() => setDetailTarget(null)}
        title="Detail Template"
        subtitle={detailTarget ? templateDisplayName(detailTarget) : undefined}
        maxWidth="max-w-xl"
      >
        {detailTarget && (
          <div className="flex-1 overflow-y-auto p-6">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
              <DetailRow label="Nama Template" value={templateDisplayName(detailTarget)} />
              <DetailRow
                label="Template ID"
                value={
                  detailTarget.kind === "META"
                    ? detailTarget.metaTemplateId ?? "-"
                    : detailTarget.id
                }
                mono
              />
              <DetailRow
                label="Kategori"
                value={detailTarget.kind === "META" ? detailTarget.metaCategory ?? "-" : "Internal"}
              />
              <DetailRow
                label="Status"
                value={detailTarget.kind === "META" ? detailTarget.metaStatus ?? "-" : "Aktif"}
              />
              <DetailRow
                label="Bahasa"
                value={detailTarget.kind === "META" ? detailTarget.metaLanguage ?? "id" : "-"}
                mono
              />
              <DetailRow label="Tipe" value={detailTarget.kind === "META" ? "Meta" : "ATTCos"} />
              <DetailRow label="Platform" value="WhatsApp" />
              <DetailRow
                label="Terakhir Sync"
                value={
                  detailTarget.kind === "META"
                    ? formatSyncTime(detailTarget.metaSyncedAt)
                    : "-"
                }
              />
            </dl>
            <div className="mt-5 border-t border-slate-100 pt-4">
              <p className="text-[11px] font-medium text-slate-500">Isi Template</p>
              <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-slate-800">
                {detailTarget.body || "-"}
              </p>
              {detailTarget.kind === "META" &&
                detailTarget.metaRejectedReason &&
                detailTarget.metaRejectedReason !== "NONE" && (
                  <p className="mt-3 text-xs text-red-600">
                    Alasan ditolak: {detailTarget.metaRejectedReason}
                  </p>
                )}
            </div>
          </div>
        )}
        <ModalFooter>
          <button
            type="button"
            onClick={() => setDetailTarget(null)}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Tutup
          </button>
        </ModalFooter>
      </Modal>

      {/* ═══════════ Delete Modal ═══════════ */}
      <Modal
        open={!!delTarget}
        onClose={() => setDelTarget(null)}
        title="Hapus Template"
        maxWidth="max-w-md"
      >
        <div className="flex-1 p-6">
          {drawerError && <FormError msg={drawerError} />}
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-red-600">
            <Warning size={22} />
          </div>
          <h4 className="mt-4 text-sm font-semibold text-slate-900">Hapus template ini?</h4>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Yakin ingin menghapus template{" "}
            <strong>&quot;{delTarget ? templateDisplayName(delTarget) : ""}&quot;</strong>?
          </p>
          <p className="mt-4 text-xs leading-relaxed text-amber-700">
            {delTarget?.kind === "META"
              ? "Template Meta akan dihapus dari WhatsApp Business Account melalui Meta. Template yang sudah disetujui tidak dapat dibuat ulang dengan nama yang sama selama 30 hari."
              : "Jika template ini dipakai oleh otomasi sistem atau kampanye aktif, sistem akan kembali ke pesan default."}
          </p>
        </div>
        <ModalFooter>
          <button
            type="button"
            onClick={() => setDelTarget(null)}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={() => void confirmDelete()}
            disabled={busy}
            className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? "Menghapus..." : "Ya, Hapus"}
          </button>
        </ModalFooter>
      </Modal>

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2.5 text-xs font-medium text-white shadow-lg">
          <CheckCircle size={14} weight="fill" className="text-green-400" />
          {toast}
        </div>
      )}
    </DashboardShell>
  );
}

// ── Sub-components ──

function FormError({ msg }: { msg: string }) {
  return (
    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-600">
      {msg}
    </p>
  );
}

function Drawer(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  if (!props.open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/30"
      style={{ animation: "tplFadeIn 0.15s ease-out" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <style>{`@keyframes tplFadeIn { from { opacity: 0 } to { opacity: 1 } }
@keyframes tplSlideIn { from { transform: translateX(24px) } to { transform: translateX(0) } }`}</style>
      <div
        className={cn(
          "flex h-full w-full flex-col border-l border-slate-200 bg-white shadow-2xl",
          props.maxWidth ?? "max-w-lg"
        )}
        style={{ animation: "tplSlideIn 0.18s cubic-bezier(0.16, 1, 0.3, 1)" }}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{props.title}</h3>
            {props.subtitle && <p className="text-xs text-slate-500">{props.subtitle}</p>}
          </div>
          <button
            onClick={props.onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Tutup"
          >
            <X size={16} />
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

function DrawerFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-4">
      {children}
    </div>
  );
}

function Modal(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  if (!props.open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4"
      style={{ animation: "tplFadeIn 0.15s ease-out" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <style>{`@keyframes tplFadeIn { from { opacity: 0 } to { opacity: 1 } }`}</style>
      <div
        className={cn(
          "flex max-h-[90vh] w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl",
          props.maxWidth ?? "max-w-lg"
        )}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{props.title}</h3>
            {props.subtitle && <p className="text-xs text-slate-500">{props.subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={props.onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Tutup"
          >
            <X size={16} />
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

function ModalFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-4">
      {children}
    </div>
  );
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-[11px] font-medium text-slate-500">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 break-words text-xs font-medium text-slate-900",
          mono && "font-mono"
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export const getServerSideProps: GetServerSideProps = withAuth(async () => ({
  props: {},
}));

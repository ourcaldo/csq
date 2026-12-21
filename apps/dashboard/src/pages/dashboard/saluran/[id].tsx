// Pengaturan Saluran - full-page channel setup. Follows the reference flow
// (identity header, tabs, settings rows) mapped only to real ATTCos fields:
// AI agent binding, channel label, per-channel access, connection info.
import { useEffect, useState } from "react";
import type { GetServerSideProps } from "next";
import Link from "next/link";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import {
  ArrowLeft,
  CloudArrowUp,
  DeviceMobile,
  Robot,
  Users,
} from "@phosphor-icons/react";
import { withAuth } from "@attcos/core/lib/auth";
import { useApi } from "@/hooks/use-api";
import { apiSend } from "@/lib/api-client";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";
import { StateNotice } from "@/components/dashboard/state-notice";
import { AgentPicker } from "@/components/dashboard/channels/agent-picker";
import { Field } from "@/components/dashboard/channels/field";
import { Toast } from "@/components/dashboard/channels/toast";
import { ChannelAccessPanel } from "@/components/dashboard/channels/access-panel";
import type {
  AgentItem,
  ChannelView,
  ToastState,
} from "@/components/dashboard/channels/types";
import { cn } from "@attcos/ui/lib/utils";

type SetupTab = "dasar" | "akses" | "koneksi";

function providerLabel(provider: ChannelView["provider"]): string {
  return provider === "CLOUD_API" ? "Meta Cloud API" : "Perangkat Tertaut";
}

function formatDate(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function InfoRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-3">
      <dt className="text-slate-500">{label}</dt>
      <dd
        className={cn(
          "font-medium text-slate-900",
          mono && "break-all font-mono text-xs"
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export default function ChannelSetupPage() {
  const router = useRouter();
  const id = typeof router.query.id === "string" ? router.query.id : null;
  const { data: session } = useSession();
  const isOwner = !!session?.user?.isOwner;
  const canConfig =
    isOwner || !!session?.user?.permissions?.includes("saluran.ubah");

  const {
    data: channelsData,
    loading,
    error: fetchError,
    refresh,
  } = useApi<{ items: ChannelView[] }>(
    "/api/dashboard/channels?includeArchived=1"
  );
  const { data: agentsData } = useApi<{ items: AgentItem[] }>(
    "/api/dashboard/agents"
  );

  const channel = id
    ? (channelsData?.items ?? []).find((c) => c.id === id) ?? null
    : null;
  const agents = agentsData?.items ?? [];

  const [tab, setTab] = useState<SetupTab>("dasar");
  const [label, setLabel] = useState("");
  const [agentId, setAgentId] = useState("");
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  useEffect(() => {
    if (!channel || loadedId === channel.id) return;
    setLabel(channel.label);
    setAgentId(channel.agentId ?? "");
    setLoadedId(channel.id);
  }, [channel, loadedId]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const tabs: Array<{ key: SetupTab; label: string }> = [
    { key: "dasar", label: "Dasar" },
    ...(isOwner ? [{ key: "akses" as const, label: "Akses" }] : []),
    { key: "koneksi", label: "Koneksi" },
  ];

  async function save() {
    if (!channel) return;
    const trimmed = label.trim();
    if (!trimmed) {
      setError("Isi nama saluran terlebih dahulu.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiSend(`/api/dashboard/channels/${channel.id}`, "PATCH", {
        label: trimmed,
        agentId: agentId || null,
      });
      refresh();
      setToast({ msg: "Pengaturan saluran disimpan.", tone: "success" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal menyimpan pengaturan.");
    } finally {
      setSaving(false);
    }
  }

  const connected = channel?.status === "CONNECTED";

  return (
    <DashboardShell
      title={channel ? channel.label : "Pengaturan Saluran"}
      description={
        channel
          ? `${providerLabel(channel.provider)} | ${
              channel.phoneNumber
                ? `+${channel.phoneNumber.replace(/^\+/, "")}`
                : "Belum pernah pairing"
            }`
          : "Kelola pengaturan saluran WhatsApp."
      }
      actions={
        <div className="flex items-center gap-2">
          <Link
            href="/dashboard/saluran"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <ArrowLeft size={14} /> Kembali
          </Link>
          {channel && tab === "dasar" && (
            <button
              type="button"
              onClick={() => void save()}
              disabled={!canConfig || saving || !label.trim()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-green-600 px-4 text-[13px] font-semibold text-white shadow-xs transition hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? "Menyimpan..." : "Simpan"}
            </button>
          )}
        </div>
      }
      headerExtra={
        <div className="flex items-center gap-6">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                "relative pb-2 text-sm font-medium transition-colors",
                tab === t.key
                  ? "text-green-700"
                  : "text-slate-500 hover:text-slate-800"
              )}
            >
              {t.label}
              {tab === t.key && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-green-600" />
              )}
            </button>
          ))}
        </div>
      }
    >
      {loading && <LoadingSkeleton rows={3} />}
      {!loading && fetchError && (
        <StateNotice variant="error" message={fetchError} />
      )}
      {!loading && !channel && (
        <StateNotice variant="error" message="Saluran tidak ditemukan." />
      )}

      {!loading && channel && (
        <div className="mx-auto max-w-4xl space-y-5">
          {error && (
            <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </p>
          )}

          {tab === "dasar" && (
            <section className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between sm:p-6">
                <div className="max-w-lg">
                  <div className="flex items-center gap-2">
                    <Robot size={17} className="text-green-600" />
                    <h2 className="text-[15px] font-semibold text-slate-900">
                      Agent AI
                    </h2>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
                    Pilih agent yang membalas sebelum percakapan ditangani tim
                    manusia. Pilih Nonaktif agar AI tidak membalas pesan.
                  </p>
                  <Link
                    href="/dashboard/agents"
                    className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-green-700 underline underline-offset-2 hover:text-green-800"
                  >
                    Kelola Agent
                  </Link>
                </div>
                <div className="w-full sm:w-64">
                  <AgentPicker
                    agents={agents}
                    value={agentId}
                    onChange={setAgentId}
                    disabled={!canConfig}
                    allowNone
                    label="Agent AI"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between sm:p-6">
                <div className="max-w-lg">
                  <h2 className="text-[15px] font-semibold text-slate-900">
                    Nama Saluran
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
                    Nama yang tampil di daftar saluran, filter inbox, dan
                    laporan.
                  </p>
                </div>
                <div className="w-full sm:w-64">
                  <Field
                    label="Nama Saluran"
                    value={label}
                    onChange={setLabel}
                    disabled={!canConfig}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between sm:p-6">
                <div className="max-w-lg">
                  <div className="flex items-center gap-2">
                    <Users size={17} className="text-green-600" />
                    <h2 className="text-[15px] font-semibold text-slate-900">
                      Akses Tim
                    </h2>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
                    Atur peran dan anggota yang dapat melihat, membalas, dan
                    mengelola saluran ini.
                  </p>
                </div>
                <div className="w-full sm:w-64 sm:text-right">
                  {isOwner ? (
                    <button
                      type="button"
                      onClick={() => setTab("akses")}
                      className="inline-flex h-9 items-center rounded-lg border border-green-200 bg-green-50 px-3.5 text-[13px] font-semibold text-green-700 transition hover:bg-green-100"
                    >
                      Atur Akses
                    </button>
                  ) : (
                    <p className="text-xs text-slate-500">
                      Hanya pemilik yang dapat mengatur akses saluran.
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between sm:p-6">
                <div className="max-w-lg">
                  <h2 className="text-[15px] font-semibold text-slate-900">
                    Status Koneksi
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
                    Koneksi, tautkan ulang, dan hapus saluran dikelola dari
                    halaman Saluran.
                  </p>
                </div>
                <div className="w-full sm:w-64 sm:text-right">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
                      channel.archivedAt
                        ? "bg-slate-100 text-slate-600"
                        : connected
                          ? "bg-green-50 text-green-700"
                          : "bg-amber-50 text-amber-700"
                    )}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        channel.archivedAt
                          ? "bg-slate-400"
                          : connected
                            ? "bg-green-500"
                            : "bg-amber-500"
                      )}
                    />
                    {channel.archivedAt
                      ? "Diarsipkan"
                      : connected
                        ? "Terhubung"
                        : "Terputus"}
                  </span>
                </div>
              </div>
            </section>
          )}

          {tab === "akses" && isOwner && (
            <ChannelAccessPanel
              channelId={channel.id}
              channelLabel={channel.label}
              isBaileys={channel.provider === "BAILEYS"}
            />
          )}

          {tab === "koneksi" && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <div className="flex items-center gap-2">
                {channel.provider === "CLOUD_API" ? (
                  <CloudArrowUp size={17} className="text-blue-600" />
                ) : (
                  <DeviceMobile size={17} className="text-green-600" />
                )}
                <h2 className="text-[15px] font-semibold text-slate-900">
                  Koneksi Saluran
                </h2>
              </div>
              <dl className="mt-4 divide-y divide-slate-100 text-sm">
                <InfoRow
                  label="Provider"
                  value={providerLabel(channel.provider)}
                />
                <InfoRow
                  label="Status"
                  value={
                    channel.archivedAt
                      ? "Diarsipkan"
                      : connected
                        ? "Terhubung"
                        : "Terputus"
                  }
                />
                <InfoRow
                  label="Nomor WhatsApp"
                  value={
                    channel.phoneNumber
                      ? `+${channel.phoneNumber.replace(/^\+/, "")}`
                      : "Belum pernah pairing"
                  }
                />
                {channel.provider === "CLOUD_API" && (
                  <InfoRow
                    label="Phone Number ID"
                    value={channel.externalId ?? "-"}
                    mono
                  />
                )}
                {channel.provider === "CLOUD_API" && channel.wabaId && (
                  <InfoRow label="WABA ID" value={channel.wabaId} mono />
                )}
                <InfoRow label="Channel ID" value={channel.id} mono />
                <InfoRow label="Dibuat" value={formatDate(channel.createdAt)} />
                <InfoRow
                  label="Terakhir Diubah"
                  value={formatDate(channel.updatedAt)}
                />
              </dl>
              <p className="mt-4 text-xs leading-relaxed text-slate-500">
                Untuk memutuskan koneksi, menautkan ulang perangkat, mengirim
                pesan uji, atau menghapus saluran, gunakan menu di halaman
                Saluran.
              </p>
            </section>
          )}
        </div>
      )}

      <Toast toast={toast} />
    </DashboardShell>
  );
}

export const getServerSideProps: GetServerSideProps = withAuth(
  async () => ({ props: {} }),
  { requiredPermission: "saluran.lihat" }
);

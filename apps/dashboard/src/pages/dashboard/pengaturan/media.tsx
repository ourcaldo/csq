// /dashboard/pengaturan/media - Penyimpanan Media (owner request
// 2026-12-14). Lists the workspace's media assets largest-first with the
// live quota and lets the owner delete assets to reclaim space when the
// mediaBytesLimit is full. OWNER-only; the delete clears message/contact
// references in the same transaction server-side.
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { TrashSimple, WarningCircle } from "@phosphor-icons/react";
import { withAuth } from "@attcos/core/lib/auth";
import { apiFetch, ApiError } from "@/lib/api-client";
import { useApi } from "@/hooks/use-api";
import { SettingsShell } from "@/components/dashboard/settings/settings-shell";
import { ConfirmDialog } from "@/components/dashboard/confirm-dialog";
import { Button } from "@attcos/ui/components/ui/button";

type MediaItem = {
  id: string;
  mimeType: string;
  byteSize: number;
  createdAt: string;
};
type Library = {
  items: MediaItem[];
  used: number;
  limit: number | null;
};

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export const getServerSideProps: GetServerSideProps = withAuth<Record<string, never>>(
  async () => ({ props: {} })
);

export default function MediaStoragePage() {
  const { data, loading, error, refresh } = useApi<Library>("/api/dashboard/media");
  const [confirm, setConfirm] = useState<MediaItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const items = data?.items ?? [];
  const used = data?.used ?? 0;
  const limit = data?.limit ?? null;
  const pct = limit === null ? null : Math.min(100, Math.round((used / limit) * 100));
  const over = limit !== null && used > limit;

  async function doDelete() {
    if (!confirm) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiFetch(`/api/dashboard/media?id=${encodeURIComponent(confirm.id)}`, {
        method: "DELETE",
      });
      setConfirm(null);
      refresh();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Gagal menghapus media.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsShell
      section="media"
      title="Penyimpanan Media"
      description="Kelola gambar dan berkas yang tersimpan di workspace, dan kosongkan kuota penyimpanan paket."
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Penyimpanan Media</h1>
          <p className="mt-1 text-xs text-slate-500">
            Media terbesar ditampilkan paling atas. Menghapus media juga menghapus tampilannya dari pesan terkait.
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-lg font-semibold text-slate-900">
            {fmtBytes(used)}{" "}
            <span className="text-sm font-normal text-slate-400">
              / {limit === null ? "tidak dibatasi" : fmtBytes(limit)}
            </span>
          </p>
          {pct !== null && (
            <div className="mt-1.5 h-1.5 w-40 rounded-full bg-slate-100">
              <div
                className={`h-1.5 rounded-full ${over ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{ width: `${Math.min(100, pct)}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {over && (
        <div className="mt-5 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-800">
          <WarningCircle size={16} weight="bold" className="mt-0.5 shrink-0" />
          <span>
            Kuota penyimpanan paket sudah terlampaui. Hapus media di bawah untuk membuka
            kembali unggahan; media masuk dari pelanggan juga ditahan sampai ada ruang.
          </span>
        </div>
      )}
      {error && (
        <div className="mt-5 rounded-md border border-slate-200 border-l-2 border-l-red-500 bg-card px-4 py-2.5 text-xs text-red-600">
          {error}
        </div>
      )}
      {actionError && (
        <div className="mt-5 rounded-md border border-slate-200 border-l-2 border-l-red-500 bg-card px-4 py-2.5 text-xs text-red-600">
          {actionError}
        </div>
      )}

      <div className="mt-6 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-y border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <th className="py-3 pr-4">Jenis</th>
              <th className="px-3 py-3 text-right">Ukuran</th>
              <th className="px-3 py-3">Diunggah / Diterima</th>
              <th className="py-3 pl-3 text-right">Tindakan</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 border-b border-slate-200">
            {loading && (
              <tr>
                <td colSpan={4} className="py-10 text-center text-xs text-slate-400">
                  Memuat...
                </td>
              </tr>
            )}
            {!loading &&
              items.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50/80">
                  <td className="py-3 pr-4 font-medium text-slate-800">{m.mimeType}</td>
                  <td className="px-3 py-3 text-right font-mono text-slate-700 tabular-nums">
                    {fmtBytes(m.byteSize)}
                  </td>
                  <td className="px-3 py-3 font-mono text-slate-500">
                    {new Date(m.createdAt).toLocaleString("id-ID", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </td>
                  <td className="py-3 pl-3 text-right">
                    <Button
                      variant="outline"
                      className="h-7 gap-1.5 px-2.5 text-[11px] text-red-600 hover:bg-red-50"
                      onClick={() => setConfirm(m)}
                    >
                      <TrashSimple size={12} />
                      Hapus
                    </Button>
                  </td>
                </tr>
              ))}
            {!loading && items.length === 0 && !error && (
              <tr>
                <td colSpan={4} className="py-10 text-center text-xs text-slate-400">
                  Belum ada media tersimpan.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title="Hapus Media"
        description={
          confirm
            ? `Hapus ${confirm.mimeType} (${fmtBytes(confirm.byteSize)})? Gambar juga hilang dari pesan yang menampilkannya. Tindakan ini tidak dapat dibatalkan.`
            : undefined
        }
        confirmLabel="Hapus Media"
        destructive
        loading={busy}
        onConfirm={() => void doDelete()}
        onCancel={() => setConfirm(null)}
      />
    </SettingsShell>
  );
}

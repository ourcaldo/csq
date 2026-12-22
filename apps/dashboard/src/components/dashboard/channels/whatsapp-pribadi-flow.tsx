import { useEffect, useRef, useState } from "react";
import {
  CheckCircle,
  DeviceMobile,
  QrCode,
  Warning,
} from "@phosphor-icons/react";
import { QRCodeSVG } from "qrcode.react";
import { apiFetch, apiSend } from "@/lib/api-client";
import { useApi } from "@/hooks/use-api";
import { AgentPicker } from "./agent-picker";
import { Field } from "./field";
import { PairingCodePanel, PairingMethodSwitch } from "./pairing-parts";
import type { AgentItem, ConnectResult } from "./types";

type Props = {
  onBack: () => void;
  onOpenSetup: (channelId: string) => void;
};

function errMsg(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function WhatsAppPribadiFlow({ onBack, onOpenSetup }: Props) {
  const { data: agentsData } = useApi<{ items: AgentItem[] }>(
    "/api/dashboard/agents"
  );
  const agents = (agentsData?.items ?? []).filter((a) => a.status === "ACTIVE");

  const [label, setLabel] = useState("");
  const [agentId, setAgentId] = useState("");
  const [tos, setTos] = useState(false);
  const [pairMode, setPairMode] = useState<"QR" | "CODE">("QR");
  const [pairNumber, setPairNumber] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const [qrAt, setQrAt] = useState<number | null>(null);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [codeAt, setCodeAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [channelId, setChannelId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const deadPolls = useRef(0);

  useEffect(() => {
    if (!agentId && agents[0]) setAgentId(agents[0].id);
  }, [agents, agentId]);

  useEffect(() => {
    if (!channelId || (!qr && !pairCode)) return;
    let active = true;
    const tick = async () => {
      try {
        const state = await apiFetch<{
          qr: string | null;
          code: string | null;
          open: boolean;
        }>(`/api/dashboard/channels/${channelId}/qr`);
        if (!active) return;
        if (state.open) {
          deadPolls.current = 0;
          setQr(null);
          setQrAt(null);
          setPairCode(null);
          setCodeAt(null);
          setSuccess(true);
        } else if (state.qr || state.code) {
          deadPolls.current = 0;
          if (state.qr) {
            setQr(state.qr);
            setQrAt((prev) => prev ?? Date.now());
          }
          if (state.code) {
            setPairCode(state.code);
            setCodeAt((prev) => prev ?? Date.now());
          }
        } else if (++deadPolls.current >= 2) {
          deadPolls.current = 0;
          setQr(null);
          setQrAt(null);
          setPairCode(null);
          setCodeAt(null);
          setError(
            "Sesi pairing berakhir. Klik tombol pairing untuk memulai ulang."
          );
        }
      } catch {
        /* ignore transient poll errors */
      }
    };
    void tick();
    const t = setInterval(tick, 3000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [channelId, qr, pairCode]);

  useEffect(() => {
    if (!pairCode) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [pairCode]);

  const qrStale = qrAt !== null && Date.now() - qrAt > 60_000;
  const codeLeftSec = codeAt
    ? Math.max(0, 180 - Math.floor((now - codeAt) / 1000))
    : 0;

  async function startPairing() {
    const trimmed = label.trim();
    if (!trimmed) {
      setError("Isi nama label saluran terlebih dahulu.");
      return;
    }
    setConnecting(true);
    setError(null);
    if (pairMode === "QR") {
      setQr(null);
      setQrAt(null);
    } else {
      setPairCode(null);
      setCodeAt(null);
    }
    try {
      const res = await apiSend<ConnectResult>(
        "/api/dashboard/channels/connect",
        "POST",
        {
          provider: "BAILEYS",
          ...(channelId ? { channelId } : {}),
          label: trimmed,
          agentId: agentId || undefined,
          config: { tosAcknowledged: true },
          ...(pairMode === "CODE"
            ? { method: "CODE", pairingNumber: pairNumber.trim() }
            : {}),
        }
      );
      setChannelId(res.channelId);
      if (res.qr) {
        setQr(res.qr);
        setQrAt(Date.now());
      }
      if (res.code) {
        setPairCode(res.code);
        setCodeAt(Date.now());
      }
      if (res.status === "CONNECTED") {
        setSuccess(true);
      }
    } catch (e) {
      setError(errMsg(e, "Gagal memulai sambungan."));
    } finally {
      setConnecting(false);
    }
  }

  if (success && channelId) {
    return (
      <div className="mx-auto w-full max-w-xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-green-50 text-green-600">
            <CheckCircle size={22} weight="fill" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              WhatsApp berhasil terhubung
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Saluran {label.trim() || "WhatsApp Pribadi"} sudah terhubung ke
              ATTCos dan siap menerima pesan.
            </p>
          </div>
        </div>
        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Selesai
          </button>
          <button
            type="button"
            onClick={() => onOpenSetup(channelId)}
            className="rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-green-700"
          >
            Atur Saluran
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="flex items-start gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-green-50 text-green-600">
          <DeviceMobile size={24} weight="fill" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Pindai QR atau Kode Pairing
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-slate-500">
            Tautkan WhatsApp di ponsel Anda dengan memindai kode QR atau memakai
            kode pairing 8 karakter.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label="Nama Label Saluran"
          value={label}
          onChange={setLabel}
          hint="mis. Support Cabang"
          disabled={connecting}
        />
        <AgentPicker
          agents={agents}
          value={agentId}
          onChange={setAgentId}
          disabled={connecting}
        />
      </div>

      <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-800">
        <Warning size={16} weight="fill" className="mt-0.5 shrink-0 text-amber-600" />
        <p>
          Metode perangkat tertaut menggunakan protokol non-resmi. Hindari
          pengiriman pesan massal (blast) agresif untuk mencegah pembatasan
          akun oleh WhatsApp.
        </p>
      </div>

      <PairingMethodSwitch
        mode={pairMode}
        onChange={(mode) => {
          setPairMode(mode);
          setQr(null);
          setQrAt(null);
          setPairCode(null);
          setCodeAt(null);
          setError(null);
        }}
        disabled={connecting}
      />

      {pairMode === "QR" ? (
        <div className="flex flex-col items-center gap-5 rounded-xl border border-zinc-200 bg-zinc-50/60 p-5 sm:flex-row">
          <div className="flex h-40 w-40 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-300 shadow-xs">
            {qr ? (
              <QRCodeSVG value={qr} size={140} level="M" />
            ) : (
              <QrCode size={64} />
            )}
          </div>
          <div className="space-y-1.5 text-xs text-zinc-600">
            <p className="font-semibold text-zinc-900">Langkah Pemindaian:</p>
            <ol className="list-decimal space-y-1 pl-4 text-zinc-500">
              <li>
                Klik tombol <strong>Generate Kode QR</strong> di bawah.
              </li>
              <li>
                Buka WhatsApp di ponsel &rarr; <strong>Perangkat Tertaut</strong>.
              </li>
              <li>Arahkan kamera ke layar; status akan aktif otomatis.</li>
            </ol>
            {qrStale && (
              <p className="text-amber-600">
                Scan belum terdeteksi setelah 1 menit. Coba lagi.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/60 p-5">
          <Field
            label="Nomor WhatsApp yang akan ditautkan"
            value={pairNumber}
            onChange={setPairNumber}
            hint="mis. 6285231695940 (tanpa + atau spasi)"
            disabled={connecting}
          />
          <PairingCodePanel
            code={pairCode}
            leftSec={codeLeftSec}
            onCopy={() => {
              if (pairCode) {
                void navigator.clipboard.writeText(pairCode);
              }
            }}
          />
          <p className="text-xs leading-relaxed text-zinc-500">
            Di ponsel: buka <strong>WhatsApp</strong> &rarr;{" "}
            <strong>Perangkat Tertaut</strong> &rarr;{" "}
            <strong>Tautkan perangkat</strong> &rarr;{" "}
            <strong>Tautkan dengan nomor telepon</strong>, lalu masukkan kode di
            atas.
          </p>
        </div>
      )}

      <label className="flex items-start gap-2 text-xs text-zinc-600">
        <input
          type="checkbox"
          checked={tos}
          disabled={connecting}
          onChange={(e) => setTos(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-900"
        />
        <span>
          Saya memahami risiko penggunaan metode perangkat tertaut dan
          menyetujui ketentuan layanan.
        </span>
      </label>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-600">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
        <button
          type="button"
          onClick={onBack}
          disabled={connecting}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Kembali ke Saluran
        </button>
        <button
          type="button"
          onClick={() => void startPairing()}
          disabled={
            connecting ||
            !tos ||
            !label.trim() ||
            (pairMode === "CODE" && !pairNumber.trim())
          }
          className="rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-green-700 disabled:opacity-50"
        >
          {connecting
            ? "Membuat sesi..."
            : pairMode === "CODE"
              ? pairCode
                ? "Buat Kode Baru"
                : "Buat Kode Pairing"
              : qr
                ? "Tampilkan Kode QR Baru"
                : "Generate Kode QR"}
        </button>
      </div>
    </div>
  );
}

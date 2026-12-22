import { Copy } from "@phosphor-icons/react";
import { cn } from "@attcos/ui/lib/utils";

// PRD 34: method switch for the Baileys pairing flow (scan QR vs phone
// number pairing code). Shared by the reconnect modal and the new-channel page.
export function PairingMethodSwitch(props: {
  mode: "QR" | "CODE";
  onChange: (mode: "QR" | "CODE") => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex w-full rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-xs font-medium">
      {(["QR", "CODE"] as const).map((m) => (
        <button
          key={m}
          type="button"
          disabled={props.disabled}
          onClick={() => props.onChange(m)}
          className={cn(
            "flex-1 rounded-md px-3 py-1.5 transition-colors",
            props.mode === m
              ? "bg-zinc-900 text-white shadow-xs"
              : "text-zinc-600 hover:bg-zinc-100 disabled:opacity-50"
          )}
        >
          {m === "QR" ? "Pindai QR" : "Kode Pairing"}
        </button>
      ))}
    </div>
  );
}

// PRD 34: the 8-character pairing code with copy button and validity
// countdown. WhatsApp expires the code server-side (~3 minutes observed).
export function PairingCodePanel(props: {
  code: string | null;
  leftSec: number;
  onCopy: () => void;
}) {
  if (!props.code) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-200 bg-white p-4 text-center text-xs text-zinc-400">
        Kode pairing akan muncul di sini setelah dibuat.
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
      <div>
        <p className="font-mono text-2xl font-bold tracking-[0.2em] text-emerald-800">
          {props.code}
        </p>
        <p className="mt-0.5 text-[11px] text-emerald-700">
          {props.leftSec > 0
            ? `Berlaku sekitar ${Math.ceil(props.leftSec / 60)} menit lagi`
            : "Kemungkinan kedaluwarsa - buat kode baru"}
        </p>
      </div>
      <button
        type="button"
        onClick={props.onCopy}
        className="shrink-0 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50"
      >
        <span className="inline-flex items-center gap-1">
          <Copy size={12} /> Salin
        </span>
      </button>
    </div>
  );
}

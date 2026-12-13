// Pricing section (owner request 2026-12-13): card layout modeled on the
// reference screenshot - three-up grid, one highlighted card with a "PALING
// POPULER" badge, big price, check-list of limits/features, solid CTA on the
// highlighted card and outline CTAs elsewhere, guarantee strip below.
//
// DATA SOURCE: the admin Plan catalog (GET /api/v1/public/plans on the api
// service, built from the Plan table the admin console edits; Free is the
// product constant). Nothing here hardcodes prices - editing a plan in the
// admin changes this page on the next revalidate (5 minutes).
import Link from "next/link";
import { Check } from "@phosphor-icons/react";
import { APP_URL } from "@/lib/brand";

export type PublicPlan = {
  id: string | null;
  name: string;
  priceIdr: number;
  featured: boolean;
  aiCreditsPerMonth: number | null;
  mauLimit: number | null;
  staffLimit: number | null;
  channelLimit: number | null;
  agentLimit: number | null;
  mediaBytesLimit: number | null;
  features: string[];
};

const FEATURE_LABELS: Record<string, string> = {
  campaigns: "Kampanye Broadcast",
  scenarios: "Skenario Otomasi",
  pipeline: "Manajemen Pipeline",
};

function idr(n: number): string {
  return "Rp " + n.toLocaleString("id-ID");
}

function num(n: number): string {
  return n.toLocaleString("id-ID");
}

function bytesLabel(n: number | null): string | null {
  if (n === null) return "Penyimpanan tanpa batas";
  const gb = n / (1024 * 1024 * 1024);
  if (gb >= 1) return `Penyimpanan media ${num(Math.round(gb))} GB`;
  return `Penyimpanan media ${num(Math.round(n / (1024 * 1024)))} MB`;
}

// One line per plan-specific limit, then the feature keys the admin enabled.
function planLines(p: PublicPlan): string[] {
  const lines: string[] = [];
  if (p.mauLimit !== null) lines.push(`Hingga ${num(p.mauLimit)} kontak (MAU)`);
  if (p.channelLimit !== null) lines.push(`${num(p.channelLimit)} saluran WhatsApp`);
  if (p.staffLimit !== null) {
    lines.push(p.staffLimit === 0 ? "Tanpa kursi staf tambahan" : `${num(p.staffLimit)} kursi staf`);
  }
  if (p.agentLimit !== null) lines.push(`${num(p.agentLimit)} agen AI`);
  if (p.aiCreditsPerMonth !== null) lines.push(`${num(p.aiCreditsPerMonth)} kredit AI / bulan`);
  const storage = bytesLabel(p.mediaBytesLimit);
  if (storage) lines.push(storage);
  for (const key of p.features) {
    const label = FEATURE_LABELS[key];
    if (label) lines.push(label);
  }
  return lines;
}

function tagline(p: PublicPlan): string {
  if (p.priceIdr === 0) return "Coba semua fitur inti, tanpa kartu kredit.";
  if (p.mauLimit === null) return "Untuk tim dengan volume pelanggan tinggi dan banyak nomor.";
  if (p.mauLimit >= 1000) return "Untuk bisnis yang sedang bertumbuh dan mulai rutin berkampanye.";
  return "Untuk tim yang baru mulai melayani pelanggan di WhatsApp.";
}

export function Pricing({ plans }: { plans: PublicPlan[] }) {
  if (plans.length === 0) return null;
  return (
    <section id="pricing" className="mx-auto w-full max-w-6xl px-6 py-20 md:px-12 lg:px-20">
      <div className="mx-auto max-w-2xl text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-green-700">Harga</p>
        <h2 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-slate-900 md:text-4xl">
          Pilih paket yang sesuai skala Anda
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-slate-500">
          Semua paket berisi agen AI, inbox bersama, dan kontrol izin yang sama. Yang berbeda
          hanya kapasitas dan fitur lanjutan. Bisa berhenti kapan saja.
        </p>
      </div>

      <div className="mt-12 grid grid-cols-1 items-stretch gap-6 md:grid-cols-2 lg:grid-cols-3">
        {plans.map((p) => {
          const featured = p.featured;
          return (
            <div
              key={p.id ?? "free"}
              className={[
                "relative flex flex-col rounded-2xl bg-white p-7 transition-shadow",
                featured
                  ? "border-2 border-green-600 shadow-[0_18px_60px_-24px_rgba(22,163,74,0.45)]"
                  : "border border-slate-200 shadow-sm hover:shadow-md",
              ].join(" ")}
            >
              {featured && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-green-700 px-3.5 py-1 text-[10px] font-bold uppercase tracking-wider text-white">
                  Paling Populer
                </span>
              )}
              <h3 className="font-display text-xl font-extrabold text-slate-900">{p.name}</h3>
              <p className="mt-1.5 min-h-[40px] text-xs leading-relaxed text-slate-500">
                {tagline(p)}
              </p>
              <div className="mt-5 flex items-baseline gap-1.5">
                <span className="font-display text-4xl font-extrabold tracking-tight text-slate-900">
                  {p.priceIdr === 0 ? "Gratis" : idr(p.priceIdr)}
                </span>
                {p.priceIdr > 0 && <span className="text-xs text-slate-500">/ bulan</span>}
              </div>
              <Link
                href={`${APP_URL}/register`}
                className={[
                  "mt-6 inline-flex h-11 w-full items-center justify-center rounded-full text-sm font-semibold transition-colors",
                  featured
                    ? "bg-green-700 text-white hover:bg-green-800"
                    : "border border-slate-300 bg-white text-slate-900 hover:bg-slate-50",
                ].join(" ")}
              >
                {p.priceIdr === 0 ? "Mulai gratis" : `Pilih ${p.name}`}
              </Link>
              <ul className="mt-7 space-y-2.5 border-t border-slate-100 pt-6">
                {planLines(p).map((line) => (
                  <li key={line} className="flex items-start gap-2 text-sm text-slate-600">
                    <Check size={16} weight="bold" className="mt-0.5 shrink-0 text-green-600" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      <div className="mt-12 flex flex-wrap items-center justify-center gap-x-8 gap-y-3 text-xs font-medium text-slate-600">
        {[
          "Percakapan terenkripsi end-to-end",
          "Data tetap di tangan Anda",
          "Ambil alih dari AI kapan saja",
          "Setiap aksi tercatat untuk audit",
        ].map((item) => (
          <span key={item} className="inline-flex items-center gap-1.5">
            <Check size={14} weight="bold" className="text-green-600" />
            {item}
          </span>
        ))}
      </div>
    </section>
  );
}

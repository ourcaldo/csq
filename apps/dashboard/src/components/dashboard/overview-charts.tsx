// Lightweight charts for the Ringkasan report. No chart dependency: line
// charts are plain SVG polylines, the pie is a CSS conic-gradient.
import { cn } from "@attcos/ui/lib/utils";

export const CHART_COLORS = [
  "#22c55e",
  "#ec4899",
  "#0f172a",
  "#f59e0b",
  "#8b5cf6",
  "#14b8a6",
  "#ef4444",
  "#64748b",
];

export type LinePoint = { label: string; value: number };

function niceMax(max: number): number {
  if (max <= 4) return Math.max(1, max);
  const rawStep = max / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  return step * 4;
}

export function LineChart({ points, color = "#0f172a" }: { points: LinePoint[]; color?: string }) {
  const W = 640;
  const H = 220;
  const left = 34;
  const right = 14;
  const top = 14;
  const bottom = 30;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const maxVal = Math.max(0, ...points.map((p) => p.value));
  const yMax = niceMax(maxVal);
  const n = points.length;
  const x = (i: number) => (n <= 1 ? left + plotW / 2 : left + (i / (n - 1)) * plotW);
  const y = (v: number) => top + plotH - (v / yMax) * plotH;
  const path = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`)
    .join(" ");
  const ticks = [0, 1, 2, 3, 4].map((i) => (yMax / 4) * i);
  const labelStep = Math.max(1, Math.ceil(n / 8));
  const showDots = n <= 31;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-[220px] w-full min-w-[520px]"
      role="img"
      aria-label="Grafik garis"
    >
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth="1" />
          <text x={left - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#64748b">
            {Number.isInteger(t) ? t : t.toFixed(1)}
          </text>
        </g>
      ))}
      <path
        d={path}
        fill="none"
        stroke={color}
        strokeWidth="2.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {showDots &&
        points.map((p, i) => (
          <circle
            key={i}
            cx={x(i)}
            cy={y(p.value)}
            r="3.5"
            fill="#fff"
            stroke={color}
            strokeWidth="2"
          />
        ))}
      {points.map(
        (p, i) =>
          (i % labelStep === 0 || i === n - 1) && (
            <text
              key={`label-${i}`}
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              fontSize="11"
              fill="#64748b"
            >
              {p.label}
            </text>
          )
      )}
    </svg>
  );
}

export function NoData({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex h-[220px] flex-col items-center justify-center text-center",
        className
      )}
    >
      <p className="text-sm font-semibold text-slate-800">Belum ada data</p>
      <p className="mt-1 text-xs text-slate-500">
        Tidak ada data pada rentang tanggal yang dipilih.
      </p>
    </div>
  );
}

export type PieSlice = { label: string; value: number; color: string };

export function PieChart({ slices }: { slices: PieSlice[] }) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  let acc = 0;
  const stops = slices
    .map((s) => {
      const start = (acc / total) * 100;
      acc += s.value;
      const end = (acc / total) * 100;
      return `${s.color} ${start}% ${end}%`;
    })
    .join(", ");

  return (
    <div className="flex flex-wrap items-center justify-center gap-6 py-2">
      <div
        className="h-44 w-44 shrink-0 rounded-full"
        style={{ background: `conic-gradient(${stops})` }}
      />
      <ul className="space-y-2">
        {slices.map((s) => (
          <li key={s.label} className="flex items-center gap-2 text-sm">
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: s.color }} />
            <span className="text-slate-600">{s.label}</span>
            <span className="font-semibold text-slate-900">
              {s.value.toLocaleString("id-ID")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Shared layout for the legal and policy pages (ToS, privacy, refund,
// contact). Same visual grammar as getting-started: slim header, kicker +
// title hero, numbered-less section rows divided by hairlines.
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ChatCircleDots } from "@phosphor-icons/react";
import { Seo } from "@attcos/ui/components/seo";
import { BRAND_NAME, BRAND_TAGLINE } from "@/lib/brand";

export type LegalSection = { title: string; body: ReactNode };

export function LegalPage({
  kicker,
  title,
  lede,
  description,
  path,
  sections,
}: {
  kicker: string;
  title: string;
  lede: string;
  description: string;
  path: string;
  sections: LegalSection[];
}) {
  return (
    <>
      <Seo
        title={title}
        description={description}
        path={path}
        siteName={BRAND_NAME}
        siteTagline={BRAND_TAGLINE}
      />
      <main className="min-h-screen bg-[#FAFAF8] text-slate-900">
        <header className="border-b border-slate-100 bg-white/70">
          <nav className="mx-auto flex h-16 max-w-3xl items-center justify-between px-6 md:px-12">
            <Link href="/" className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-green-700 text-white">
                <ChatCircleDots size={18} weight="fill" />
              </span>
              <span className="font-display text-lg font-extrabold tracking-tight">ATTCos</span>
            </Link>
            <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900">
              <ArrowLeft size={14} weight="bold" /> Kembali ke beranda
            </Link>
          </nav>
        </header>

        <section className="mx-auto max-w-3xl px-6 pb-8 pt-14 md:px-12 md:pt-20">
          <p className="font-mono-data text-xs font-medium uppercase tracking-[0.2em] text-green-700">{kicker}</p>
          <h1 className="mt-4 font-display text-3xl font-extrabold tracking-tight md:text-4xl lg:text-5xl">
            {title}
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-600 md:text-lg">{lede}</p>
          <p className="mt-3 text-sm text-slate-400">Terakhir diperbarui: 14 Desember 2026</p>
        </section>

        <div className="mx-auto max-w-3xl px-6 pb-24 md:px-12">
          <div className="divide-y divide-slate-100 border-t border-slate-100">
            {sections.map((s) => (
              <section key={s.title} className="py-8 md:py-10">
                <h2 className="font-display text-xl font-bold tracking-tight md:text-2xl">{s.title}</h2>
                <div className="mt-3 space-y-4 text-base leading-relaxed text-slate-600">{s.body}</div>
              </section>
            ))}
          </div>
        </div>
      </main>
    </>
  );
}

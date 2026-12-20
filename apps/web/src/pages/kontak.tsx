// Halaman Kontak (contact us). Static site, no form backend, so the page
// drives the one real channel: email to support with the context we need to
// answer fast, plus links to the self-serve docs.
import type { ReactNode } from "react";
import Link from "next/link";
import { EnvelopeSimple, ArrowRight } from "@phosphor-icons/react";
import { LegalPage } from "@/components/legal";
import { SUPPORT_EMAIL, APP_URL } from "@/lib/brand";

const DESCRIPTION =
  "Hubungi tim ATTCos untuk bantuan teknis, pertanyaan penagihan, atau permintaan terkait data pribadi. Semua permintaan ditangani lewat email support.";

function p(children: ReactNode) {
  return <p>{children}</p>;
}

export default function ContactPage() {
  return (
    <LegalPage
      kicker="Kontak"
      title="Hubungi kami"
      lede="Pertanyaan tentang produk, tagihan, atau data pribadi? Kirim email ke support. Kami membaca setiap pesan dan membalas dalam 1 sampai 2 hari kerja."
      description={DESCRIPTION}
      path="/kontak"
      sections={[
        {
          title: "Email support",
          body: (
            <>
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-slate-800"
              >
                <EnvelopeSimple size={16} weight="bold" /> {SUPPORT_EMAIL}
              </a>
              {p("Satu alamat untuk semua keperluan: bantuan teknis, penagihan dan langganan, kerja sama, serta permintaan data pribadi sesuai Kebijakan Privasi.")}
            </>
          ),
        },
        {
          title: "Agar cepat ditangani",
          body: (
            <>
              {p("Sertakan informasi berikut pada email Anda:")}
              <ul className="list-disc space-y-1 pl-5 text-sm md:text-base">
                <li>nama workspace atau toko dan email akun yang dipakai;</li>
                <li>deskripsi singkat masalah atau pertanyaan;</li>
                <li>tangkapan layar atau pesan galat bila ada;</li>
                <li>untuk urusan penagihan: tanggal dan jumlah pembayaran.</li>
              </ul>
            </>
          ),
        },
        {
          title: "Bantuan mandiri",
          body: (
            <>
              {p("Sebagian besar pertanyaan sudah terjawab di dokumentasi dan FAQ:")}
              <ul className="space-y-2 text-sm md:text-base">
                <li>
                  <Link href="/getting-started" className="inline-flex items-center gap-1.5 font-medium text-green-700 hover:underline">
                    Panduan memasang ATTCos <ArrowRight size={13} weight="bold" />
                  </Link>
                </li>
                <li>
                  <Link href="/#faq" className="inline-flex items-center gap-1.5 font-medium text-green-700 hover:underline">
                    Pertanyaan yang sering diajukan <ArrowRight size={13} weight="bold" />
                  </Link>
                </li>
                <li>
                  <a href={`${APP_URL}/login`} className="inline-flex items-center gap-1.5 font-medium text-green-700 hover:underline">
                    Masuk ke dashboard <ArrowRight size={13} weight="bold" />
                  </a>
                </li>
              </ul>
            </>
          ),
        },
        {
          title: "Kebijakan terkait",
          body: (
            <>
              <p>
                <Link href="/syarat-ketentuan" className="font-medium text-green-700 underline-offset-2 hover:underline">Syarat dan Ketentuan</Link>
                {" "} - {" "}
                <Link href="/privasi" className="font-medium text-green-700 underline-offset-2 hover:underline">Kebijakan Privasi</Link>
                {" "} - {" "}
                <Link href="/refund" className="font-medium text-green-700 underline-offset-2 hover:underline">Kebijakan Refund</Link>
              </p>
            </>
          ),
        },
      ]}
    />
  );
}

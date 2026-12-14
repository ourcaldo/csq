// Kebijakan Privasi for Attcos. Drafted with the privacy-policy skill
// structure (data types -> use -> legal basis -> sharing -> retention ->
// rights), grounded in the real stack: hosted multi-tenant Postgres,
// WhatsApp via Meta Cloud API or Baileys, Google Sheets OAuth, LLM provider,
// payments via Polar. Indonesian jurisdiction: UU PDP No. 27/2022.
import type { ReactNode } from "react";
import { LegalPage } from "@/components/legal";
import { OPERATOR_NAME, SUPPORT_EMAIL } from "@/lib/brand";

const DESCRIPTION =
  "Kebijakan Privasi Attcos: data apa yang dikumpulkan, bagaimana digunakan, dengan siapa dibagikan, berapa lama disimpan, dan hak Anda menurut UU PDP.";

function p(children: ReactNode) {
  return <p>{children}</p>;
}

export default function PrivacyPage() {
  return (
    <LegalPage
      kicker="Legal"
      title="Kebijakan Privasi"
      lede="Kami mengumpulkan data seminimal yang dibutuhkan untuk menjalankan layanan Attcos. Halaman ini menjelaskan data apa yang kami proses, untuk apa, dan hak apa yang Anda miliki atas data tersebut."
      description={DESCRIPTION}
      path="/privasi"
      sections={[
        {
          title: "1. Siapa kami dan cakupan kebijakan",
          body: (
            <>
              {p("Kebijakan ini diterbitkan oleh " + OPERATOR_NAME + ", operator layanan Attcos (\"kami\"). Ini berlaku untuk situs marketing Attcos, dashboard, dan seluruh fitur layanan. Jika Anda pengunjung situs saja, lihat bagian 2 dan 3; jika Anda pengguna layanan, seluruh bagian berlaku.")}
            </>
          ),
        },
        {
          title: "2. Data yang kami kumpulkan",
          body: (
            <>
              <p className="font-semibold text-slate-900">Data akun.</p>
              {p("Nama, email, dan kata sandi (tersimpan dalam bentuk hash) saat Anda mendaftar, serta informasi workspace seperti nama toko.")}
              <p className="mt-2 font-semibold text-slate-900">Data bisnis yang Anda unggah.</p>
              {p("Produk, harga, stok, FAQ, kebijakan toko, dan dokumen pendukung dari berkas Excel/CSV, PDF, Google Sheets, atau input manual yang Anda tambahkan sendiri.")}
              <p className="mt-2 font-semibold text-slate-900">Data percakapan pelanggan.</p>
              {p("Pesan WhatsApp yang dikirim dan diterima lewat nomor yang Anda sambungkan, beserta lampirannya, karena ini diperlukan agent untuk menjawab pelanggan.")}
              <p className="mt-2 font-semibold text-slate-900">Data teknis.</p>
              {p("Alamat IP, jenis perangkat dan peramban, serta log akses yang dipakai menjaga keamanan sistem.")}
              <p className="mt-2 font-semibold text-slate-900">Data pembayaran.</p>
              {p("Status langganan, tagihan, dan metadata pembayaran. Data kartu dan detail pembayaran Anda diproses oleh penyedia pembayaran kami (Polar) dan tidak pernah kami simpan.")}
            </>
          ),
        },
        {
          title: "3. Cara kami menggunakan data",
          body: (
            <>
              <ul className="list-disc space-y-1 pl-5 text-sm md:text-base">
                <li>menjalankan layanan: agent menjawab pelanggan memakai data bisnis dan percakapan yang Anda kelola;</li>
                <li>menyediakan dashboard, inbox bersama, laporan, dan penagihan langganan;</li>
                <li>menjaga keamanan: mendeteksi penyalahgunaan, penipuan, dan gangguan sistem;</li>
                <li>memenuhi kewajiban hukum, termasuk audit aksi agent sesuai fitur pencatatan kami.</li>
              </ul>
              {p("Situs marketing Attcos tidak memasang pelacak iklan atau analitik pihak ketiga. Kami tidak menjual data Anda kepada siapa pun.")}
            </>
          ),
        },
        {
          title: "4. Dasar pemrosesan",
          body: (
            <>
              {p("Kami memproses data berdasarkan: pelaksanaan kontrak (untuk menjalankan layanan yang Anda langgani), persetujuan (bila Anda atau pelanggan Anda menghubungkan kanal dan data secara sukarela), kepentingan sah kami menjaga keamanan dan memperbaiki layanan, serta kewajiban hukum.")}
            </>
          ),
        },
        {
          title: "5. Pihak ketiga",
          body: (
            <>
              {p("Untuk menjalankan layanan, data dapat diproses oleh: penyedia infrastruktur dan basis data (Render dan Neon, dengan server di wilayah Singapura), penyedia model AI yang menjalankan agent, Meta (WhatsApp Cloud API, bila Anda memakai kanal resmi), Google (Google Sheets, bila Anda menghubungkan spreadsheet), dan Polar sebagai pemroses pembayaran.")}
              {p("Setiap pemroses hanya menerima data seminimal yang diperlukan untuk fungsinya. Mereka terikat perjanjian pemrosesan data dan tidak boleh memakai data Anda untuk tujuan lain.")}
            </>
          ),
        },
        {
          title: "6. Retensi data",
          body: (
            <>
              {p("Data akun dan langganan disimpan selama akun Anda aktif. Data percakapan dan data bisnis disimpan selama workspace Anda aktif, lalu dihapus paling lama 90 hari setelah akun ditutup, kecuali hukum mewajibkan kami menyimpannya lebih lama.")}
              {p("Riwayat audit aksi agent disimpan lebih lama sebagai bukti aktivitas sesuai kebutuhan keamanan dan hukum.")}
            </>
          ),
        },
        {
          title: "7. Hak Anda",
          body: (
            <>
              {p("Menurut UU Perlindungan Data Pribadi No. 27 Tahun 2022 dan peraturan yang berlaku, Anda berhak:")}
              <ul className="list-disc space-y-1 pl-5 text-sm md:text-base">
                <li>mendapat salinan dan informasi tentang data pribadi Anda yang kami proses;</li>
                <li>meminta perbaikan data yang tidak akurat;</li>
                <li>meminta penghapusan data, bila tidak ada kewajiban hukum menyimpannya;</li>
                <li>menarik persetujuan untuk pemrosesan berbasis persetujuan;</li>
                <li>keberatan atas pemrosesan tertentu dan meminta pembatasannya;</li>
                <li>menuntut ganti rugi bila pemrosesan Anda melanggar hukum.</li>
              </ul>
              <p>
                Permintaan dapat dikirim ke{" "}
                <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>.
              </p>
            </>
          ),
        },
        {
          title: "8. Keamanan",
          body: (
            <>
              {p("Data tiap bisnis terisolasi per tenant, akses dipisahkan per peran, koneksi terenkripsi (TLS), dan setiap aksi agent tercatat untuk audit. Kami membatasi akses internal hanya pada personel yang membutuhkannya.")}
              {p("Tidak ada sistem yang sepenuhnya bebas risiko. Bila terjadi insiden yang memengaruhi data Anda, kami memberitahu Anda dan pemegang data secepatnya sesuai kewajiban hukum.")}
            </>
          ),
        },
        {
          title: "9. Anak",
          body: (
            <>
              {p("Layanan ini ditujukan untuk bisnis dan tidak dimaksudkan untuk anak di bawah 13 tahun. Kami tidak sengaja mengumpulkan data anak. Bila Anda meyakini ada data anak yang terkumpul tanpa persetujuan orang tua, hubungi kami untuk penghapusan.")}
            </>
          ),
        },
        {
          title: "10. Perubahan kebijakan",
          body: (
            <>
              {p("Kami dapat memperbarui kebijakan ini seiring perkembangan layanan. Perubahan besar kami umumkan lewat email atau dashboard paling lambat 14 hari sebelum berlaku. Tanggal pembaruan selalu tercantum di atas halaman ini.")}
            </>
          ),
        },
        {
          title: "11. Hubungi kami",
          body: (
            <>
              <p>
                Untuk pertanyaan privasi atau penjelasan lebih lanjut, hubungi kami di{" "}
                <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>.
                Kami menanggapi permintaan terkait data pribadi paling lama 14 hari kerja.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}

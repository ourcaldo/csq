// Syarat dan Ketentuan (ToS) for Attcos. Operated by PT Attcos Teknologi
// Indonesia. Content drafted with the privacy-policy skill's legal-page
// structure, grounded in what the product actually does: self-host or hosted
// multi-tenant WhatsApp AI agent, monthly subscriptions via Polar.
import type { ReactNode } from "react";
import Link from "next/link";
import { LegalPage } from "@/components/legal";
import { OPERATOR_NAME, SUPPORT_EMAIL } from "@/lib/brand";

const DESCRIPTION =
  "Syarat dan Ketentuan penggunaan Attcos: akun, paket dan pembayaran langganan bulanan, izin dan tanggung jawab penggunaan AI, hingga batasan tanggung jawab.";

function p(children: ReactNode) {
  return <p>{children}</p>;
}

export default function TermsPage() {
  return (
    <LegalPage
      kicker="Legal"
      title="Syarat dan Ketentuan"
      lede="Ketentuan ini mengatur penggunaan situs dan layanan Attcos. Dengan mendaftar atau menggunakan Attcos, Anda menyetujui seluruh ketentuan di bawah ini."
      description={DESCRIPTION}
      path="/syarat-ketentuan"
      sections={[
        {
          title: "1. Tentang ketentuan ini",
          body: (
            <>
              {p("Attcos adalah platform agen AI untuk operasi pelanggan di WhatsApp, dijalankan oleh " + OPERATOR_NAME + " (\"kami\"). Layanan mencakup dashboard, agent AI, kanal WhatsApp, dan fitur pendukung lainnya yang kami sediakan dari waktu ke waktu.")}
              {p("Ketentuan ini berlaku untuk semua pengguna: pemilik usaha (owner), staf, dan siapa pun yang mengakses layanan atas nama sebuah akun. Saat Anda mengelola staf di dalam workspace, Anda bertanggung jawab memastikan mereka juga terikat pada ketentuan ini.")}
            </>
          ),
        },
        {
          title: "2. Akun dan keamanan",
          body: (
            <>
              {p("Anda mendaftar dengan email dan kata sandi, atau lewat cara lain yang kami sediakan. Anda wajib menjaga kerahasiaan kredensial akun dan bertanggung jawab atas seluruh aktivitas yang terjadi melalui akun Anda.")}
              {p("Anda harus memberikan informasi yang benar saat mendaftar dan menjaganya tetap akurat. Kami dapat menangguhkan atau menutup akun yang memberikan informasi palsu, menggunakan layanan secara menyalahi hukum, atau membahayakan pengguna lain.")}
            </>
          ),
        },
        {
          title: "3. Penggunaan yang diperbolehkan",
          body: (
            <>
              {p("Attcos hanya boleh digunakan untuk keperluan bisnis yang sah. Anda tidak diperbolehkan:")}
              <ul className="list-disc space-y-1 pl-5 text-sm md:text-base">
                <li>menggunakan Attcos untuk spam, penipuan, penjualan barang ilegal, atau aktivitas yang melanggar hukum Indonesia;</li>
                <li>mengirim pesan yang menyalahi ketentuan platform pihak ketiga, termasuk ketentuan WhatsApp dan Meta;</li>
                <li>mencoba merusak, mengganggu, atau mengakses sistem kami tanpa izin;</li>
                <li>membalikkan rekayasa layanan atau mengambil datanya untuk membangun produk pesaing.</li>
              </ul>
            </>
          ),
        },
        {
          title: "4. Paket, pembayaran, dan perpanjangan",
          body: (
            <>
              {p("Attcos tersedia dalam paket gratis dan paket berbayar bulanan. Harga, batas paket, dan fitur tiap paket tercantum pada halaman Harga dan dapat berubah; perubahan harga berlaku untuk periode berikutnya dan kami umumkan lebih dulu.")}
              {p("Pembayaran diproses oleh penyedia pembayaran kami (Polar). Kami tidak menyimpan data kartu Anda. Langganan diperpanjang otomatis setiap bulan sampai Anda berhenti. Anda dapat berhenti kapan saja lewat dashboard; akses tetap berjalan sampai akhir periode yang sudah dibayar.")}
              <p>
                Ketentuan pengembalian dana diatur terpisah pada{" "}
                <Link href="/refund" className="font-medium text-green-700 underline-offset-2 hover:underline">Kebijakan Refund</Link>.
              </p>
            </>
          ),
        },
        {
          title: "5. Agent AI dan tanggung jawab Anda",
          body: (
            <>
              {p("Agent AI Attcos menjawab pelanggan berdasarkan data bisnis yang Anda unggah dan aturan yang Anda tetapkan. Desainnya: membaca secara default, menulis hanya dengan izin per tool, dan aksi sensitif memerlukan persetujuan Anda. Meski demikian, AI dapat keliru.")}
              {p("Anda bertanggung jawab memeriksa data yang diunggah, mengatur izin dengan hati-hati, meninjau percakapan, dan mengambil alih dari agent saat diperlukan. Kami tidak menjamin jawaban AI selalu akurat, lengkap, atau sesuai keinginan Anda, dan Attcos bukan pengganti nasihat hukum, pajak, atau keuangan profesional.")}
            </>
          ),
        },
        {
          title: "6. Data Anda",
          body: (
            <>
              <p>
                Anda memiliki data bisnis dan percakapan pelanggan yang Anda olah di Attcos. Cara kami memproses data diatur dalam{" "}
                <Link href="/privasi" className="font-medium text-green-700 underline-offset-2 hover:underline">Kebijakan Privasi</Link>.
                Anda wajib memastikan pengolahan data pelanggan Anda melalui Attcos memiliki dasar yang sah, misalnya persetujuan pelanggan.
              </p>
            </>
          ),
        },
        {
          title: "7. Ketersediaan layanan",
          body: (
            <>
              {p("Kami berupaya menjaga layanan tetap tersedia, namun tidak menjamin layanan bebas gangguan. Untuk penggunaan self-host, ketersediaan ditentukan oleh server dan jaringan Anda sendiri.")}
              {p("Kami dapat melakukan pemeliharaan, pembaruan, atau perubahan fitur. Fitur yang bersifat uji coba dapat diubah atau dihentikan sewaktu-waktu.")}
            </>
          ),
        },
        {
          title: "8. Pengakhiran",
          body: (
            <>
              {p("Anda dapat berhenti menggunakan Attcos kapan saja dengan berhenti berlangganan dari dashboard. Kami dapat menutup akun yang melanggar ketentuan ini, tertunggak pembayarannya, atau membahayakan sistem dan pengguna lain.")}
              {p("Saat akun ditutup, data Anda dihapus sesuai periode retensi pada Kebijakan Privasi, kecuali kami wajib menyimpannya menurut hukum.")}
            </>
          ),
        },
        {
          title: "9. Batasan tanggung jawab",
          body: (
            <>
              {p("Layanan disediakan sebagaimana adanya. Sepanjang diizinkan hukum yang berlaku, kami tidak bertanggung jawab atas kerugian tidak langsung, kehilangan keuntungan, atau kerugian data yang timbul dari penggunaan layanan.")}
              {p("Total tanggung jawab kami atas klaim apa pun terkait layanan dibatasi maksimal pada jumlah yang telah Anda bayarkan kepada kami dalam tiga bulan sebelum klaim diajukan.")}
            </>
          ),
        },
        {
          title: "10. Perubahan ketentuan",
          body: (
            <>
              {p("Kami dapat memperbarui ketentuan ini sewaktu-waktu. Untuk perubahan yang berdampak besar, kami memberitahu lewat email atau dashboard paling lambat 14 hari sebelum berlaku. Terus menggunakan layanan setelah tanggal berlaku berarti Anda menyetujui versi terbaru.")}
            </>
          ),
        },
        {
          title: "11. Hukum yang berlaku",
          body: (
            <>
              {p("Ketentuan ini tunduk pada hukum Republik Indonesia. Sengketa diselesaikan secara musyawarah terlebih dahulu; bila tidak tercapai, melalui pengadilan yang berwenang di wilayah hukum Jakarta Selatan.")}
            </>
          ),
        },
        {
          title: "12. Hubungi kami",
          body: (
            <>
              <p>
                Pertanyaan tentang ketentuan ini dapat dikirim ke{" "}
                <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>.
                Halaman{" "}
                <Link href="/kontak" className="font-medium text-green-700 underline-offset-2 hover:underline">Kontak</Link>{" "}
                memuat cara menghubungi kami untuk semua keperluan.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}

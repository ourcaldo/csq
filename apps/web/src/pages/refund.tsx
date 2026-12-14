// Kebijakan Refund for Attcos. Drafted with the terms-of-service-generator
// skill's subscription/refund module and audited against the consumer-fairness
// scanner (R3: auto-renewal disclosed, cancellation as easy as subscribing,
// R1: no blanket exclusions). Monthly Polar subscriptions.
import type { ReactNode } from "react";
import Link from "next/link";
import { LegalPage } from "@/components/legal";
import { SUPPORT_EMAIL } from "@/lib/brand";

const DESCRIPTION =
  "Kebijakan pengembalian dana Attcos: siklus langganan bulanan, perpanjangan otomatis, cara pembatalan satu klik dari dashboard, kelayakan refund, proses dan waktu pencairan, serta penanganan chargeback.";

function paras(list: string[]): ReactNode {
  return <>{list.map((t, i) => <p key={i}>{t}</p>)}</>;
}

export default function RefundPage() {
  return (
    <LegalPage
      kicker="Legal"
      title="Kebijakan Refund"
      lede="Langganan Attcos bersifat bulanan, dapat dibatalkan kapan saja dari dashboard, dan diperpanjang otomatis hanya sampai Anda memutuskan untuk berhenti. Kebijakan ini menjelaskan kapan pembayaran dapat dikembalikan dan bagaimana prosesnya."
      description={DESCRIPTION}
      path="/refund"
      sections={[
        {
          title: "1. Ringkasan",
          body: paras([
            "Kami ingin Anda membayar hanya untuk layanan yang benar-benar dapat Anda gunakan. Karena itu: pembatalan dilakukan sendiri dari dashboard tanpa perlu menghubungi siapa pun, akses tetap berjalan sampai akhir periode yang sudah dibayar, dan pengembalian dian diberikan untuk kesalahan penagihan atau kegagalan layanan yang merupakan tanggung jawab kami.",
            "Kebijakan ini adalah bagian dari Syarat dan Ketentuan dan berlaku untuk semua pengguna berbayar Attcos. Pengguna paket gratis tidak melakukan pembayaran, sehingga tidak ada dana yang dapat diminta kembali.",
          ]),
        },
        {
          title: "2. Siklus langganan dan perpanjangan otomatis",
          body: paras([
            "Langganan berbayar berjalan per periode bulanan, dihitung sejak pembayaran berhasil. Setiap langganan diperpanjang otomatis pada akhir periode dengan harga yang sama seperti periode sebelumnya, kecuali kami memberitahukan perubahan harga paling lambat 14 hari sebelum perpanjangan berikutnya.",
            "Perpanjangan otomatis diinformasikan di halaman harga sebelum Anda berlangganan pertama kali. Anda dapat mematikan perpanjangan otomatis kapan saja sebelum tanggal tagihan dengan berhenti berlangganan dari dashboard.",
            "Kami tidak menawarkan uji coba yang berubah menjadi langganan berbayar secara diam-diam. Jika suatu saat kami menyediakan uji coba berbayar, Anda akan menerima pengingat sebelum uji coba berakhir dan sebelum penagihan pertama dilakukan.",
          ]),
        },
        {
          title: "3. Cara membatalkan langganan",
          body: paras([
            "Pembatalan dilakukan sendiri dari dashboard pada menu pengaturan paket: pilih berhenti berlangganan dan pembatalan berlaku pada akhir periode berjalan. Prosesnya membutuhkan waktu paling lama satu menit, tidak dikenakan biaya, dan tidak memerlukan panggilan telepon atau email ke tim kami.",
            "Setelah pembatalan, Anda tetap dapat menggunakan seluruh fitur paket sampai akhir periode yang telah dibayar. Kami tidak lagi menagih setelah tanggal tersebut.",
            "Jika fitur pembatalan di dashboard tidak berfungsi atau Anda tidak dapat mengaksesnya, kirim email ke " + SUPPORT_EMAIL + " sebelum tanggal tagihan; kami membatalkan dari sisi kami dan mengonfirmasi melalui email.",
          ]),
        },
        {
          title: "4. Kapan refund diberikan",
          body: (
            <>
              <p>Kami mengembalikan pembayaran apabila salah satu kondisi berikut terjadi:</p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
                <li><strong className="text-slate-900">Pemotongan ganda</strong>: penagihan yang sama tertagih dua kali untuk periode yang sama.</li>
                <li><strong className="text-slate-900">Kesalahan teknis penagihan</strong>: pemotongan dengan jumlah yang salah, pemotongan setelah pembatalan yang dilakukan sebelum tanggal tagihan, atau pemotongan atas langganan yang sudah berhenti.</li>
                <li><strong className="text-slate-900">Layanan tidak dapat digunakan sama sekali</strong> sepanjang periode berjalan karena kelalaian kami (kegagalan pada sisi kami, bukan pada kanal pihak ketiga, server self-host, atau konfigurasi Anda) dan gangguan tersebut tidak kami selesaikan dalam waktu yang wajar setelah Anda melaporkannya.</li>
                <li><strong className="text-slate-900">Pembayaran belum terpakai</strong>: Anda baru membayar dan belum menggunakan layanan pada periode tersebut, lalu mengajukan pembatalan dan refund dalam 7 hari kalender sejak pembayaran.</li>
              </ul>
              <p>Untuk kondisi ketiga, refund dapat diberikan secara proporsional terhadap sisa periode yang terdampak, atau berupa kredit layanan bila Anda setuju.</p>
            </>
          ),
        },
        {
          title: "5. Kondisi yang tidak dapat direfund",
          body: (
            <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
              <li>periode yang sudah sebagian atau seluruhnya terpakai, di luar empat kondisi pada bagian 4;</li>
              <li>kredit, kuota, fitur promosi, atau paket yang diperoleh secara gratis;</li>
              <li>penurunan, pemblokiran, atau penghentian nomor WhatsApp oleh Meta atau WhatsApp yang diakibatkan oleh konten, volume, atau cara pengiriman pesan Anda;</li>
              <li>gangguan yang disebabkan oleh layanan pihak ketiga di luar kendali kami, server self-host Anda, jaringan Anda, atau kesalahan konfigurasi;</li>
              <li>penutupan akun karena pelanggaran Syarat dan Ketentuan, penipuan, atau aktivitas ilegal;</li>
              <li>biaya bank, pajak yang telah kami setorkan, atau selisih kurs yang timbul pada proses pengembalian.</li>
            </ul>
          ),
        },
        {
          title: "6. Cara mengajukan refund",
          body: (
            <p>
              Kirim pengajuan ke{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>{" "}
              dari email akun Anda, paling lama 30 hari kalender sejak pembayaran yang disengketa, dengan menyertakan: nama Workspace, email akun, tanggal dan jumlah pembayaran, bukti pembayaran bila ada, dan penjelasan singkat alasannya. Kami dapat meminta informasi tambahan seperlunya dan akan mengonfirmasi penerimaan pengajuan melalui email.
            </p>
          ),
        },
        {
          title: "7. Proses, waktu, dan bentuk pencairan",
          body: paras([
            "Pengajuan ditinjau paling lama 7 hari kerja sejak kami menerima informasi yang lengkap. Kami menyampaikan keputusan beserta alasannya melalui email, termasuk bila pengajuan ditolak.",
            "Bila disetujui, dana dikembalikan ke metode pembayaran semula melalui pemroses pembayaran kami (Polar). Waktu tempuh mengikuti metode pembayaran dan lembaga keuangan Anda, umumnya 5 sampai 14 hari kerja sejak persetujuan. Kami tidak dapat mencairkan dana ke rekening yang berbeda dari asal pembayaran, kecuali diwajibkan hukum.",
            "Refund menutup langganan untuk periode yang direfund. Jika Anda berada di tengah periode yang masih aktif dengan sisa kuota, akses berakhir sesuai ketentuan refund yang disetujui.",
          ]),
        },
        {
          title: "8. Perubahan paket dan prorasi",
          body: paras([
            "Anda dapat berpindah paket kapan saja. Naik paket berlaku segera dengan tagihan tambahan dihitung proporsional untuk sisa periode berjalan. Turun paket berlaku pada periode berikutnya; paket berjalan tetap aktif sampai periode saat ini berakhir dan tidak ada refund untuk selisih paket pada periode berjalan.",
            "Perubahan harga untuk periode berikutnya diumumkan paling lambat 14 hari sebelum penagihan, dan Anda dapat berhenti sebelum tanggal tersebut tanpa terkena harga baru.",
          ]),
        },
        {
          title: "9. Chargeback",
          body: paras([
            "Sebelum mengajukan chargeback atau sengketa pembayaran ke bank atau penyedia kartu Anda, mohon hubungi kami terlebih dahulu melalui " + SUPPORT_EMAIL + ". Sebagian besar masalah dapat kami selesaikan lebih cepat daripada proses chargeback.",
            "Chargeback yang diajukan tanpa kontak sebelumnya dapat menyebabkan penangguhan akun selama proses verifikasi berlangsung. Bila chargeback terbukti tidak beralasan, kami berhak menghentikan layanan dan menolak langganan Anda di kemudian hari.",
          ]),
        },
        {
          title: "10. Perubahan kebijakan dan hukum yang berlaku",
          body: (
            <>
              <p>
                Kebijakan ini dapat diperbarui sewaktu-waktu. Versi yang berlaku bagi pengajuan Anda adalah versi yang tercantum pada halaman ini pada saat pengajuan diajukan, dan versi yang berlaku bagi pembayaran Anda adalah versi pada saat pembayaran dilakukan.
              </p>
              <p>
                Kebijakan ini tunduk pada hukum Republik Indonesia dan merupakan bagian dari{" "}
                <Link href="/syarat-ketentuan" className="font-medium text-green-700 underline-offset-2 hover:underline">Syarat dan Ketentuan</Link>.
                Jika terjadi pertentangan antara kebijakan ini dan Syarat dan Ketentuan mengenai pengembalian dana, kebijakan ini yang berlaku.
              </p>
            </>
          ),
        },
        {
          title: "11. Hubungi kami",
          body: (
            <p>
              Pertanyaan tentang penagihan, pembatalan, atau refund dapat dikirim ke{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>.
              Ketentuan lengkap penggunaan layanan ada pada{" "}
              <Link href="/syarat-ketentuan" className="font-medium text-green-700 underline-offset-2 hover:underline">Syarat dan Ketentuan</Link>{" "}
              dan{" "}
              <Link href="/privasi" className="font-medium text-green-700 underline-offset-2 hover:underline">Kebijakan Privasi</Link>.
            </p>
          ),
        },
      ]}
    />
  );
}

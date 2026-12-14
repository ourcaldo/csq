// Kebijakan Privasi for Attcos. Drafted with the privacy-policy-generator
// skill (lawve-ai: GDPR/CNIL structure) and localized to UU PDP No. 27/2022,
// grounded in the real stack: hosted multi-tenant Postgres (Neon, Singapore),
// WhatsApp via Meta Cloud API or Baileys, Google Sheets OAuth, an
// OpenAI-compatible LLM provider, payments via Polar.
import type { ReactNode } from "react";
import Link from "next/link";
import { LegalPage } from "@/components/legal";
import { OPERATOR_NAME, SUPPORT_EMAIL } from "@/lib/brand";

const DESCRIPTION =
  "Kebijakan Privasi Attcos: kategori data yang diproses, dasar hukum, pemrosesan oleh AI, pihak ketiga, transfer internasional, retensi, keamanan, dan hak Anda menurut UU PDP No. 27/2022.";

function paras(list: string[]): ReactNode {
  return <>{list.map((t, i) => <p key={i}>{t}</p>)}</>;
}

export default function PrivacyPage() {
  return (
    <LegalPage
      kicker="Legal"
      title="Kebijakan Privasi"
      lede="Kebijakan ini menjelaskan data pribadi apa yang kami proses saat Anda menggunakan situs dan layanan Attcos, untuk apa data tersebut diproses, dengan siapa dibagikan, berapa lama disimpan, dan hak apa yang Anda miliki menurut UU Perlindungan Data Pribadi No. 27 Tahun 2022."
      description={DESCRIPTION}
      path="/privasi"
      sections={[
        {
          title: "1. Pengendali data dan cakupan",
          body: paras([
            "Pengendali data pribadi untuk situs dan layanan Attcos adalah " + OPERATOR_NAME + " (\"kami\"). Kebijakan ini berlaku untuk situs marketing attcos.com, dashboard, API, dan seluruh fitur Layanan.",
            "Untuk Data Pelanggan yang masuk melalui kanal yang Anda sambungkan, Anda bertindak sebagai pengendali data dan kami bertindak sebagai pemroses. Kami memproses Data Pelanggan hanya berdasarkan instruksi Anda dan untuk menjalankan Layanan, sebagaimana diatur pada bagian 6 dan 7.",
            "Kebijakan ini tidak berlaku untuk situs atau layanan pihak ketiga yang Anda akses melalui tautan dari Layanan. Kebijakan privasi pihak ketiga tersebut berlaku atas data yang mereka proses.",
          ]),
        },
        {
          title: "2. Kategori data yang kami proses",
          body: (
            <>
              <p className="font-semibold text-slate-900">a. Data akun dan identitas</p>
              <p>Nama, alamat email, kata sandi (disimpan dalam bentuk hash), nama badan usaha, peran pengguna (pemilik atau staf), dan pengaturan preferensi.</p>
              <p className="mt-2 font-semibold text-slate-900">b. Data bisnis</p>
              <p>Produk, harga, stok, FAQ, kebijakan toko, dan dokumen pendukung yang Anda unggah melalui Excel/CSV, PDF, Google Sheets, atau input manual. Data ini diperlukan agar agent dapat menjawab pelanggan sesuai informasi yang benar.</p>
              <p className="mt-2 font-semibold text-slate-900">c. Data pelanggan dan percakapan</p>
              <p>Nomor WhatsApp, nama profil, isi pesan, lampiran, status percakapan, dan catatan yang dibuat staf Anda. Data ini timbul dari interaksi pelanggan dengan kanal yang Anda sambungkan.</p>
              <p className="mt-2 font-semibold text-slate-900">d. Data teknis</p>
              <p>Alamat IP, jenis perangkat dan peramban, waktu akses, log kesalahan, dan log audit aksi agent. Log audit mencatat aksi yang mengubah data beserta nilai sebelum dan sesudah.</p>
              <p className="mt-2 font-semibold text-slate-900">e. Data pembayaran</p>
              <p>Status langganan, riwayat tagihan, dan metadata transaksi. Data kartu dan instrumen pembayaran diproses oleh penyedia pembayaran kami (Polar) dan tidak pernah kami simpan.</p>
              <p className="mt-2 font-semibold text-slate-900">f. Data komunikasi dukungan</p>
              <p>Isi email atau pesan dukungan, termasuk lampiran dan riwayat penanganannya.</p>
              <p className="mt-2">Kami tidak dengan sengaja memproses data pribadi yang bersifat sensitif (misalnya data kesehatan, biometrik, atau keyakinan) melalui situs marketing. Jika Data Bisnis atau Data Pelanggan Anda memuat data sensitif, Anda bertanggung jawab memastikan dasar pemrosesan dan perlindungan tambahan yang disyaratkan hukum.</p>
            </>
          ),
        },
        {
          title: "3. Sumber data",
          body: (
            <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
              <li><strong className="text-slate-900">Dari Anda</strong>: saat mendaftar, mengunggah data bisnis, menghubungi dukungan, atau berlangganan.</li>
              <li><strong className="text-slate-900">Dari penggunaan Layanan</strong>: log akses, log audit, dan data teknis yang terbentuk otomatis.</li>
              <li><strong className="text-slate-900">Dari kanal yang Anda sambungkan</strong>: pesan dan profil pelanggan dari WhatsApp Cloud API atau Baileys.</li>
              <li><strong className="text-slate-900">Dari penyedia pihak ketiga</strong>: status pembayaran dari Polar dan data spreadsheet dari Google Sheets bila Anda menghubungkannya.</li>
            </ul>
          ),
        },
        {
          title: "4. Tujuan pemrosesan dan dasar hukum",
          body: (
            <>
              <p>Kami memproses data pribadi hanya untuk tujuan berikut, dengan dasar hukum menurut UU PDP No. 27/2022:</p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
                <li><strong className="text-slate-900">Menyediakan Layanan</strong> (menjalankan agent, dashboard, inbox, dan penagihan): pelaksanaan perjanjian dengan Anda.</li>
                <li><strong className="text-slate-900">Mengelola akun dan akses staf</strong>: pelaksanaan perjanjian dan kepentingan sah kami menjaga keamanan akun.</li>
                <li><strong className="text-slate-900">Dukungan pelanggan</strong>: pelaksanaan perjanjian dan persetujuan Anda saat menghubungi kami.</li>
                <li><strong className="text-slate-900">Keamanan, pencegahan penyalahgunaan, dan audit</strong>: kepentingan sah kami melindungi Layanan dan pengguna lain.</li>
                <li><strong className="text-slate-900">Peningkatan produk</strong>: kepentingan sah kami, dengan data yang diagregasi dan tidak mengidentifikasi individu bila memungkinkan.</li>
                <li><strong className="text-slate-900">Kewajiban hukum</strong>: penyimpanan catatan pajak, penanganan sengketa, dan permintaan otoritas yang sah.</li>
                <li><strong className="text-slate-900">Komunikasi produk</strong>: persetujuan Anda, yang dapat ditarik kapan saja.</li>
              </ul>
              <p>Kami tidak menggunakan data Anda untuk tujuan baru yang tidak kompatibel dengan tujuan di atas tanpa memberi tahu Anda terlebih dahulu dan, bila disyaratkan, meminta persetujuan baru.</p>
            </>
          ),
        },
        {
          title: "5. Pemrosesan dengan bantuan AI",
          body: paras([
            "Untuk menghasilkan jawaban, agent mengirim bagian percakapan yang relevan beserta Data Bisnis yang diperlukan kepada penyedia model AI yang kami gunakan melalui API. Pengiriman ini dibatasi pada konteks yang dibutuhkan untuk menjawab pesan pada saat itu.",
            "Penyedia model AI memproses data tersebut berdasarkan perjanjian layanan dengan kami dan hanya untuk menghasilkan respons. Kami tidak memberikan data Anda kepada penyedia model untuk melatih model publik.",
            "Jawaban agent dapat ditinjau, dikoreksi, atau diambil alih oleh staf Anda kapan saja. Kami mencatat aksi agent yang mengubah data untuk keperluan audit.",
            "Jika Anda menggunakan model AI sendiri melalui konfigurasi self-host, pemrosesan data oleh penyedia model tersebut sepenuhnya berada dalam kendali dan tanggung jawab Anda.",
          ]),
        },
        {
          title: "6. Penerima dan pemroses pihak ketiga",
          body: (
            <>
              <p>Kami membagikan data kepada pemroses berikut, hanya sejauh diperlukan untuk menjalankan Layanan:</p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
                <li><strong className="text-slate-900">Penyedia infrastruktur dan basis data</strong> (Render dan Neon) untuk menjalankan aplikasi dan menyimpan data. Server kami berada di wilayah Singapura.</li>
                <li><strong className="text-slate-900">Penyedia model AI</strong> untuk menghasilkan respons agent.</li>
                <li><strong className="text-slate-900">Meta</strong> bila Anda menggunakan WhatsApp Cloud API, untuk pengiriman dan penerimaan pesan.</li>
                <li><strong className="text-slate-900">Google</strong> bila Anda menghubungkan Google Sheets, untuk membaca dan menyinkronkan spreadsheet.</li>
                <li><strong className="text-slate-900">Polar</strong> sebagai pemroses pembayaran untuk memproses langganan dan tagihan.</li>
                <li><strong className="text-slate-900">Penyedia email</strong> untuk mengirim email transaksional seperti verifikasi, tagihan, dan pemberitahuan keamanan.</li>
              </ul>
              <p>Kami juga dapat mengungkapkan data jika diwajibkan hukum, diperintahkan otoritas yang berwenang, atau diperlukan untuk melindungi hak, keamanan, dan properti kami atau pihak lain. Kami tidak menjual data pribadi Anda kepada siapa pun.</p>
            </>
          ),
        },
        {
          title: "7. Transfer internasional",
          body: paras([
            "Data Layanan dapat disimpan dan diproses di luar Indonesia, termasuk di Singapura tempat infrastruktur kami beroperasi, dan di negara tempat pemroses kami beroperasi.",
            "Sesuai UU PDP No. 27/2022, transfer ke luar Indonesia dilakukan dengan memastikan tingkat perlindungan yang setara atau lebih tinggi, melalui perjanjian pemrosesan data, kewajiban kerahasiaan, dan mekanisme lain yang diakui hukum. Ringkasan pengaturan ini dapat diminta melalui alamat kontak pada bagian 15.",
          ]),
        },
        {
          title: "8. Retensi data",
          body: (
            <>
              <p>Kami menyimpan data hanya selama diperlukan untuk tujuan pemrosesan:</p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
                <li><strong className="text-slate-900">Data akun dan langganan</strong>: selama akun aktif, lalu dihapus paling lama 90 hari setelah akun ditutup.</li>
                <li><strong className="text-slate-900">Data bisnis dan percakapan</strong>: selama Workspace aktif, lalu dihapus paling lama 90 hari setelah akun ditutup.</li>
                <li><strong className="text-slate-900">Log audit aksi agent</strong>: disimpan lebih lama sebagai bukti aktivitas untuk keperluan keamanan dan hukum.</li>
                <li><strong className="text-slate-900">Catatan tagihan dan pajak</strong>: sesuai kewajiban perpajakan yang berlaku di Indonesia.</li>
                <li><strong className="text-slate-900">Data dukungan</strong>: paling lama 24 bulan setelah tiket ditutup.</li>
              </ul>
              <p>Jika hukum mewajibkan penyimpanan lebih lama, data disimpan hanya sebatas kewajiban tersebut dan tidak digunakan untuk tujuan lain. Data yang dihapus dari sistem aktif dapat tetap berada dalam cadangan terenkripsi hingga siklus pencadangan berakhir.</p>
            </>
          ),
        },
        {
          title: "9. Keamanan",
          body: paras([
            "Kami menerapkan langkah teknis dan organisasi yang wajar untuk melindungi data pribadi, antara lain: enkripsi koneksi (TLS), isolasi data per Workspace dengan pembatasan akses di tingkat basis data, pemisahan peran pengguna, kata sandi dalam bentuk hash, pembatasan akses internal pada personel yang membutuhkan, serta pencatatan audit untuk aksi yang mengubah data.",
            "Meskipun demikian, tidak ada sistem yang sepenuhnya bebas risiko. Anda juga bertanggung jawab menjaga kredensial akun, mengatur peran staf, dan segera melaporkan dugaan akses tidak sah.",
            "Jika terjadi insiden yang memengaruhi data pribadi Anda, kami akan memberitahukan Anda dan pihak yang berwenang sesuai batas waktu dan tata cara yang diwajibkan UU PDP No. 27/2022.",
          ]),
        },
        {
          title: "10. Hak Anda sebagai subjek data",
          body: (
            <>
              <p>Menurut UU PDP No. 27/2022 dan peraturan pelaksanaannya, Anda berhak untuk:</p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
                <li>memperoleh informasi tentang identitas, tujuan, dan dasar pemrosesan data pribadi Anda;</li>
                <li>mengakses dan memperoleh salinan data pribadi Anda yang kami proses;</li>
                <li>meminta pembaruan atau perbaikan data yang tidak akurat atau tidak lengkap;</li>
                <li>meminta penghapusan data pribadi, bila tidak ada kewajiban hukum yang mengharuskan penyimpanannya;</li>
                <li>menarik persetujuan atas pemrosesan yang didasarkan pada persetujuan;</li>
                <li>mengajukan keberatan atas pemrosesan yang berdampak signifikan terhadap Anda;</li>
                <li>meminta pembatasan pemrosesan dalam keadaan tertentu;</li>
                <li>memperoleh dan menggunakan data pribadi Anda dalam format yang umum digunakan (portabilitas);</li>
                <li>mengajukan gugatan dan menuntut ganti rugi atas pelanggaran pemrosesan data pribadi;</li>
                <li>mengadukan pelanggaran perlindungan data pribadi kepada lembaga pengawas yang berwenang.</li>
              </ul>
              <p>Permintaan dapat diajukan melalui alamat pada bagian 15. Kami dapat meminta verifikasi identitas untuk melindungi data Anda, dan akan menanggapi paling lama 14 hari kerja. Kami tidak membebankan biaya untuk permintaan yang wajar, kecuali diizinkan hukum untuk permintaan berulang yang berlebihan.</p>
            </>
          ),
        },
        {
          title: "11. Keputusan otomatis dan interaksi dengan agent",
          body: paras([
            "Agent AI menjawab pelanggan secara otomatis berdasarkan aturan yang Anda tetapkan. Agent tidak membuat keputusan yang menimbulkan akibat hukum bagi pelanggan tanpa keterlibatan manusia, kecuali Anda mengonfigurasinya demikian.",
            "Staf Anda dapat mengambil alih percakapan kapan saja, meninjau jawaban agent, dan menonaktifkan aksi otomatis tertentu melalui pengaturan izin. Untuk permintaan pelanggan yang memerlukan keputusan manusia, arahkan pelanggan kepada staf Anda.",
          ]),
        },
        {
          title: "12. Cookie dan teknologi serupa",
          body: paras([
            "Situs marketing attcos.com tidak memasang cookie iklan atau analitik pihak ketiga. Situs hanya memuat aset yang diperlukan untuk menampilkan halaman.",
            "Dashboard menggunakan cookie sesi yang diperlukan untuk autentikasi dan keamanan. Cookie ini tidak digunakan untuk pelacakan lintas situs dan berakhir saat sesi berakhir atau Anda keluar.",
            "Anda dapat mengatur cookie melalui peramban Anda. Menonaktifkan cookie sesi akan mencegah Anda masuk ke dashboard.",
          ]),
        },
        {
          title: "13. Anak dan pengguna di bawah umur",
          body: paras([
            "Layanan ditujukan untuk badan usaha dan pengguna berusia 18 tahun ke atas. Kami tidak dengan sengaja mengumpulkan data pribadi anak di bawah 13 tahun.",
            "Jika Anda meyakini kami memproses data anak tanpa dasar yang sah, hubungi kami melalui alamat pada bagian 15 dan kami akan menindaklanjuti untuk penghapusan.",
          ]),
        },
        {
          title: "14. Perubahan kebijakan",
          body: paras([
            "Kami dapat memperbarui kebijakan ini seiring perubahan Layanan atau kewajiban hukum. Tanggal pembaruan selalu tercantum di bagian atas halaman ini.",
            "Untuk perubahan material yang memengaruhi hak Anda, kami memberitahukan melalui email atau dashboard paling lambat 14 hari sebelum berlaku, dan bila diwajibkan hukum, meminta persetujuan baru.",
          ]),
        },
        {
          title: "15. Hubungi kami dan pengaduan",
          body: (
            <>
              <p>
                Pertanyaan, permintaan hak subjek data, atau keluhan terkait privasi dapat dikirim ke{" "}
                <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>.
                Sertakan nama, email akun, dan rincian permintaan agar kami dapat memprosesnya dengan cepat.
              </p>
              <p>
                Jika Anda tidak puas dengan tanggapan kami, Anda berhak mengajukan pengaduan kepada lembaga pengawas perlindungan data pribadi yang berwenang di Indonesia. Kebijakan ini juga dilengkapi oleh{" "}
                <Link href="/syarat-ketentuan" className="font-medium text-green-700 underline-offset-2 hover:underline">Syarat dan Ketentuan</Link>{" "}
                dan{" "}
                <Link href="/refund" className="font-medium text-green-700 underline-offset-2 hover:underline">Kebijakan Refund</Link>.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}

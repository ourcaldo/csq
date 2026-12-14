// Syarat dan Ketentuan (ToS) for Attcos. Drafted with the
// terms-of-service-generator skill (lawve-ai template + consumer-fairness
// scanner) and localized to Indonesian law: UU ITE, UU PDP No. 27/2022, UU
// Perlindungan Konsumen No. 8/1999. Grounded in what the product actually
// does: WhatsApp AI agent, self-host or hosted, monthly Polar subscriptions.
import type { ReactNode } from "react";
import Link from "next/link";
import { LegalPage } from "@/components/legal";
import { OPERATOR_NAME, SUPPORT_EMAIL } from "@/lib/brand";

const DESCRIPTION =
  "Syarat dan Ketentuan Attcos: akun, kanal WhatsApp, batasan agent AI, langganan dan pembayaran, ketersediaan layanan, kekayaan intelektual, penghentian, dan penyelesaian sengketa.";

function paras(list: string[]): ReactNode {
  return <>{list.map((t, i) => <p key={i}>{t}</p>)}</>;
}

export default function TermsPage() {
  return (
    <LegalPage
      kicker="Legal"
      title="Syarat dan Ketentuan"
      lede="Ketentuan ini mengatur penggunaan situs dan layanan Attcos. Dengan mendaftar, mengakses dashboard, atau menggunakan layanan, Anda menyetujui ketentuan ini beserta Kebijakan Privasi dan Kebijakan Refund yang menjadi bagian tidak terpisahkan."
      description={DESCRIPTION}
      path="/syarat-ketentuan"
      sections={[
        {
          title: "1. Pendahuluan dan penerimaan ketentuan",
          body: paras([
            "Situs, dashboard, dan layanan Attcos (secara bersama disebut \"Layanan\") dioperasikan oleh " + OPERATOR_NAME + " (\"kami\", \"milik kami\"). Ketentuan ini merupakan perjanjian yang mengikat antara Anda, baik secara pribadi maupun atas nama badan usaha yang Anda wakili, dengan kami.",
            "Dengan membuat akun, mencentang kotak persetujuan, atau menggunakan Layanan, Anda menyatakan telah membaca, memahami, dan menyetujui ketentuan ini. Jika Anda tidak setuju, jangan gunakan Layanan.",
            "Anda menyatakan bahwa Anda berusia minimal 18 tahun dan memiliki kewenangan hukum untuk mengikat diri Anda atau badan usaha yang Anda wakili. Jika Anda menggunakan Layanan untuk badan usaha, \"Anda\" mencakup badan usaha tersebut beserta seluruh pengguna yang Anda undang.",
            "Layanan dapat menyertakan ketentuan tambahan untuk fitur tertentu, misalnya ketentuan penggunaan kanal WhatsApp atau program uji coba. Ketentuan tambahan tersebut berlaku sebagai bagian dari ketentuan ini.",
          ]),
        },
        {
          title: "2. Definisi",
          body: (
            <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
              <li><strong className="text-slate-900">Attcos</strong>: platform agen AI untuk operasi pelanggan, termasuk dashboard, agent, inbox, kampanye, skenario, dan integrasi kanal.</li>
              <li><strong className="text-slate-900">Workspace</strong>: ruang kerja milik satu badan usaha di dalam Attcos, berisi pengguna, agent, kanal, dan data bisnis.</li>
              <li><strong className="text-slate-900">Agent AI</strong>: program otomatis yang menjawab pelanggan berdasarkan data dan aturan yang Anda konfigurasi.</li>
              <li><strong className="text-slate-900">Data Bisnis</strong>: produk, harga, stok, FAQ, kebijakan, dan dokumen lain yang Anda unggah atau sambungkan.</li>
              <li><strong className="text-slate-900">Data Pelanggan</strong>: pesan, nomor, nama, dan lampiran dari pelanggan yang berkomunikasi melalui kanal yang Anda sambungkan.</li>
              <li><strong className="text-slate-900">Konten</strong>: seluruh data, teks, gambar, dan materi yang Anda masukkan ke Layanan.</li>
              <li><strong className="text-slate-900">Langganan</strong>: paket berbayar dengan siklus bulanan yang memberi akses ke fitur dan kuota tertentu.</li>
            </ul>
          ),
        },
        {
          title: "3. Layanan Attcos",
          body: paras([
            "Attcos membantu badan usaha melayani pelanggan di WhatsApp menggunakan agen AI yang membaca Data Bisnis Anda. Layanan mencakup dashboard, inbox bersama, pengaturan izin per aksi, pencatatan audit, kampanye, dan integrasi data dari unggahan berkas, Google Sheets, atau input manual.",
            "Attcos tersedia dalam dua model: (a) hosted, yaitu Layanan yang kami jalankan untuk Anda; dan (b) self-host, yaitu perangkat lunak yang Anda pasang dan jalankan pada server Anda sendiri. Pada model self-host, ketersediaan, keamanan infrastruktur, dan pencadangan data sepenuhnya menjadi tanggung jawab Anda.",
            "Kami dapat menambah, mengubah, atau menghentikan fitur dari waktu ke waktu. Fitur yang ditandai uji coba atau beta dapat berubah atau dihentikan tanpa jaminan keberlanjutan.",
          ]),
        },
        {
          title: "4. Akun, workspace, dan keamanan",
          body: paras([
            "Anda wajib memberikan informasi yang benar, lengkap, dan terkini saat mendaftar, termasuk identitas badan usaha dan alamat email yang aktif. Anda bertanggung jawab memperbarui informasi tersebut.",
            "Anda bertanggung jawab atas kerahasiaan kredensial akun dan atas seluruh aktivitas yang terjadi melalui akun tersebut, termasuk aktivitas staf yang Anda undang ke Workspace. Jangan membagikan kata sandi atau kunci API kepada pihak yang tidak berwenang.",
            "Anda wajib memberi tahu kami segera melalui " + SUPPORT_EMAIL + " jika mengetahui atau menduga adanya akses tidak sah, kebocoran kredensial, atau penyalahgunaan akun.",
            "Kami dapat menangguhkan atau menutup akun yang memuat informasi palsu, digunakan untuk kegiatan yang melanggar hukum, atau menimbulkan risiko bagi pengguna lain atau sistem kami, dengan pemberitahuan bila memungkinkan.",
          ]),
        },
        {
          title: "5. Penggunaan yang dilarang",
          body: (
            <>
              <p>Anda tidak diperbolehkan menggunakan Layanan untuk:</p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm md:text-base">
                <li>mengirim pesan massal tanpa persetujuan penerima, spam, penipuan, atau skema investasi ilegal;</li>
                <li>menawarkan atau memfasilitasi barang dan jasa yang dilarang hukum Indonesia, termasuk narkotika, perjudian ilegal, senjata, dan layanan keuangan tanpa izin;</li>
                <li>menyalahi ketentuan platform pihak ketiga, termasuk Ketentuan Layanan dan Kebijakan WhatsApp Business serta Meta;</li>
                <li>menyalahgunakan Data Pelanggan, misalnya menjual atau membagikannya kepada pihak lain di luar keperluan layanan;</li>
                <li>mengakses sistem kami tanpa izin, melakukan uji penetrasi tanpa persetujuan tertulis, atau mengganggu ketersediaan Layanan;</li>
                <li>membalikkan rekayasa, menyalin, atau menggunakan Layanan untuk membangun produk pesaing;</li>
                <li>mengunggah kode berbahaya atau konten yang melanggar hak kekayaan intelektual pihak lain.</li>
              </ul>
              <p>Pelanggaran dapat mengakibatkan penangguhan atau penghentian akses sesuai bagian 17.</p>
            </>
          ),
        },
        {
          title: "6. Kanal WhatsApp dan layanan pihak ketiga",
          body: paras([
            "Attcos terhubung dengan layanan pihak ketiga yang memiliki ketentuan sendiri, antara lain WhatsApp Cloud API dari Meta, Google Sheets, penyedia model AI, dan pemroses pembayaran. Penggunaan layanan pihak ketiga tersebut tunduk pada ketentuan masing-masing penyedia, dan Anda bertanggung jawab mematuhinya.",
            "Untuk WhatsApp Cloud API, Anda wajib memiliki akun WhatsApp Business yang sah dan mematuhi kebijakan Meta, termasuk aturan jendela balasan 24 jam, persetujuan penerima untuk pesan templat, dan kebijakan konten. Pelanggaran dapat menyebabkan pembatasan atau pemblokiran nomor oleh Meta, yang berada di luar kendali kami.",
            "Untuk kanal Baileys yang menggunakan nomor pribadi, Anda memahami dan menerima risiko pemblokiran nomor oleh WhatsApp. Attcos menyediakan opsi ini sebagai alternatif dengan peringatan yang jelas; keputusan penggunaan dan risikonya sepenuhnya milik Anda.",
            "Kami tidak mengendalikan dan tidak bertanggung jawab atas perubahan kebijakan, gangguan, atau penghentian layanan pihak ketiga yang memengaruhi Layanan.",
          ]),
        },
        {
          title: "7. Agent AI, batasannya, dan tanggung jawab Anda",
          body: paras([
            "Agent AI membaca Data Bisnis dan menjawab pelanggan secara otomatis. Desain keamanan Attcos adalah: membaca secara default, menulis hanya dengan izin per tool, dan aksi sensitif memerlukan persetujuan pemilik Workspace. Setiap aksi yang mengubah data dicatat dalam audit log.",
            "Meskipun demikian, model AI dapat menghasilkan jawaban yang tidak akurat, tidak lengkap, atau tidak sesuai konteks. Anda bertanggung jawab untuk: meninjau dan memperbarui Data Bisnis, mengatur izin dan aturan dengan hati-hati, memantau percakapan, dan mengambil alih dari agent ketika diperlukan.",
            "Agent AI bukan pengganti nasihat hukum, pajak, medis, atau keuangan profesional. Jangan mengandalkan agent untuk mengambil keputusan yang memerlukan penilaian manusia atau memiliki akibat hukum.",
            "Anda bertanggung jawab atas pernyataan dan janji yang disampaikan agent kepada pelanggan Anda, sejauh hal itu timbul dari Data Bisnis dan aturan yang Anda berikan.",
          ]),
        },
        {
          title: "8. Konten dan data Anda",
          body: paras([
            "Anda tetap memiliki seluruh hak atas Konten dan Data Bisnis Anda. Kami tidak mengklaim kepemilikan atas Konten Anda.",
            "Anda memberi kami lisensi terbatas, non-eksklusif, dan dapat dicabut untuk menyimpan, memproses, dan menampilkan Konten semata-mata untuk menjalankan Layanan bagi Anda, termasuk meneruskannya kepada pemroses yang tercantum dalam Kebijakan Privasi. Lisensi ini berakhir ketika Konten dihapus atau akun ditutup, kecuali penyimpanan yang diwajibkan hukum.",
            "Anda menyatakan memiliki hak dan dasar yang sah untuk memproses Data Pelanggan melalui Attcos, termasuk dasar pemrosesan menurut UU PDP No. 27/2022 dan persetujuan pelanggan bila disyaratkan. Anda adalah pengendali data pelanggan Anda; kami bertindak sebagai pemroses sejauh menyangkut Data Pelanggan.",
            "Jika Anda mengirimkan masukan atau saran tentang Layanan, Anda memberi kami izin untuk menggunakannya tanpa kewajiban atribusi atau kompensasi, tanpa mengungkap informasi rahasia Anda.",
          ]),
        },
        {
          title: "9. Paket, langganan, dan pembayaran",
          body: paras([
            "Attcos menyediakan paket gratis dan paket berbayar bulanan. Harga, kuota, dan fitur setiap paket tercantum pada halaman Harga dan dapat berubah. Perubahan harga berlaku pada periode penagihan berikutnya dan kami beritahukan sebelumnya melalui email atau dashboard.",
            "Langganan berbayar diperpanjang otomatis setiap bulan sampai Anda berhenti. Anda dapat berhenti kapan saja melalui dashboard, dan akses tetap berjalan sampai akhir periode yang telah dibayar. Pembatalan tidak memerlukan kontak ke tim kami dan tidak dikenakan biaya.",
            "Pembayaran diproses oleh penyedia pembayaran kami, Polar. Kami tidak menyimpan data kartu Anda. Dengan berlangganan, Anda juga menyetujui ketentuan penyedia pembayaran sejauh relevan dengan transaksi Anda.",
            "Harga yang tercantum belum termasuk pajak yang berlaku. Anda bertanggung jawab atas pajak, retribusi, atau biaya bank yang timbul dari pembayaran, kecuali ditentukan lain oleh hukum.",
            "Jika pembayaran gagal atau tertunggak melewati masa tenggang yang wajar, kami dapat menangguhkan fitur berbayar atau menghentikan Langganan setelah pemberitahuan. Data Anda tetap disimpan sesuai Kebijakan Privasi.",
          ]),
        },
        {
          title: "10. Pengembalian dana",
          body: (
            <p>
              Ketentuan pengembalian dana diatur terpisah pada{" "}
              <Link href="/refund" className="font-medium text-green-700 underline-offset-2 hover:underline">Kebijakan Refund</Link>{" "}
              yang menjadi bagian dari ketentuan ini. Ringkasnya: pembatalan berlaku pada akhir periode, dan pengembalian dana diberikan untuk pemotongan ganda, kesalahan teknis penagihan, atau layanan yang tidak dapat digunakan sama sekali karena kelalaian kami.
            </p>
          ),
        },
        {
          title: "11. Ketersediaan, pemeliharaan, dan gangguan",
          body: paras([
            "Kami berupaya menjaga Layanan tetap tersedia, tetapi tidak menjamin Layanan bebas gangguan atau selalu tersedia. Kami dapat melakukan pemeliharaan terjadwal dengan pemberitahuan yang wajar melalui dashboard atau email.",
            "Untuk model self-host, ketersediaan sepenuhnya bergantung pada server, jaringan, dan konfigurasi Anda. Kami tidak bertanggung jawab atas gangguan yang disebabkan oleh infrastruktur Anda.",
            "Kami tidak bertanggung jawab atas kegagalan yang disebabkan oleh keadaan di luar kendali wajar kami, termasuk bencana alam, gangguan jaringan penyedia, serangan siber berskala besar, perubahan kebijakan platform pihak ketiga, dan tindakan pemerintah.",
            "Kecuali disepakati secara terpisah dalam perjanjian tertulis, kami tidak memberikan jaminan tingkat layanan (SLA) tertentu.",
          ]),
        },
        {
          title: "12. Dukungan",
          body: (
            <p>
              Dukungan diberikan melalui email ke{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>{" "}
              pada hari kerja, dengan target respons 1 sampai 2 hari kerja. Waktu respons bukan jaminan penyelesaian masalah, dan dukungan tidak mencakup pengembangan fitur khusus kecuali disepakati terpisah.
            </p>
          ),
        },
        {
          title: "13. Kekayaan intelektual",
          body: paras([
            "Seluruh hak kekayaan intelektual atas Layanan, termasuk perangkat lunak, desain, merek Attcos, dokumentasi, dan materi pendukung lainnya, dimiliki oleh kami atau pemberi lisensi kami. Ketentuan ini tidak mengalihkan hak kepemilikan apa pun kepada Anda selain hak terbatas untuk menggunakan Layanan.",
            "Selama Langganan aktif dan Anda mematuhi ketentuan ini, kami memberi Anda lisensi terbatas, non-eksklusif, tidak dapat dialihkan, dan dapat dicabut untuk menggunakan Layanan sesuai paket Anda.",
            "Anda tidak boleh menghapus, menyembunyikan, atau mengubah pemberitahuan hak cipta dan merek pada Layanan, serta tidak boleh menggunakan merek Attcos tanpa persetujuan tertulis kami.",
          ]),
        },
        {
          title: "14. Kerahasiaan",
          body: paras([
            "Masing-masing pihak dapat menerima informasi rahasia pihak lain dalam menjalankan Layanan. Penerima wajib menjaga kerahasiaan informasi tersebut, menggunakannya hanya untuk keperluan perjanjian ini, dan melindunginya dengan tingkat kehati-hatian yang wajar.",
            "Kewajiban kerahasiaan tidak berlaku untuk informasi yang telah menjadi milik publik tanpa pelanggaran, telah diketahui penerima sebelum pengungkapan, atau wajib diungkapkan menurut hukum dengan pemberitahuan yang memungkinkan pihak lain menempuh upaya hukum.",
          ]),
        },
        {
          title: "15. Jaminan dan penafian",
          body: paras([
            "Layanan disediakan \"sebagaimana adanya\" dan \"sebagaimana tersedia\". Sepanjang diizinkan hukum yang berlaku, kami menafikan seluruh jaminan tersurat maupun tersirat, termasuk jaminan kelayakan untuk diperdagangkan, kesesuaian untuk tujuan tertentu, dan tidak adanya pelanggaran hak pihak ketiga.",
            "Kami tidak menjamin bahwa Layanan akan memenuhi seluruh kebutuhan Anda, berjalan tanpa kesalahan, atau kompatibel dengan seluruh layanan pihak ketiga. Penafian ini tidak menghapus hak konsumen yang tidak dapat dikesampingkan menurut UU Perlindungan Konsumen No. 8/1999 atau hukum lain yang berlaku.",
          ]),
        },
        {
          title: "16. Batasan tanggung jawab",
          body: paras([
            "Sepanjang diizinkan hukum yang berlaku, kami tidak bertanggung jawab atas kerugian tidak langsung, insidental, khusus, atau konsekuensial, termasuk kehilangan keuntungan, kehilangan peluang usaha, atau kehilangan data yang timbul dari penggunaan atau ketidakmampuan menggunakan Layanan.",
            "Total tanggung jawab kami atas seluruh klaim yang timbul dari atau berkaitan dengan ketentuan ini dibatasi pada jumlah yang telah Anda bayarkan kepada kami dalam tiga bulan terakhir sebelum peristiwa yang menjadi dasar klaim. Untuk pengguna paket gratis, batas tersebut adalah Rp 0, sepanjang diizinkan hukum.",
            "Batasan ini tidak berlaku untuk kesengajaan atau kelalaian berat kami, kematian atau cedera badan, serta hal-hal yang menurut hukum tidak dapat dibatasi.",
          ]),
        },
        {
          title: "17. Penghentian dan penutupan akun",
          body: paras([
            "Anda dapat berhenti menggunakan Layanan kapan saja dan menutup akun melalui dashboard atau dengan menghubungi dukungan. Penutupan akun tidak membatalkan kewajiban pembayaran yang telah timbul sebelum tanggal penutupan.",
            "Kami dapat menangguhkan atau menutup akun jika terjadi pelanggaran material atas ketentuan ini, penyalahgunaan Layanan, tunggakan pembayaran yang tidak diselesaikan setelah pemberitahuan, atau kewajiban hukum yang mengharuskan demikian. Bila memungkinkan, kami memberi pemberitahuan dan kesempatan perbaikan yang wajar sebelum penutupan.",
            "Setelah akun ditutup, akses ke Layanan berakhir. Data Anda dihapus sesuai periode retensi pada Kebijakan Privasi, kecuali kami wajib menyimpannya menurut hukum. Anda bertanggung jawab mengekspor data yang diperlukan sebelum penutupan.",
            "Ketentuan yang menurut sifatnya tetap berlaku setelah penghentian, termasuk kerahasiaan, kekayaan intelektual, penafian, batasan tanggung jawab, dan penyelesaian sengketa, tetap berlaku.",
          ]),
        },
        {
          title: "18. Perubahan ketentuan",
          body: paras([
            "Kami dapat memperbarui ketentuan ini dari waktu ke waktu. Perubahan non-material berlaku saat dipublikasikan pada halaman ini dengan tanggal pembaruan.",
            "Untuk perubahan material yang memengaruhi hak atau kewajiban Anda secara signifikan, kami memberitahukan melalui email atau dashboard paling lambat 14 hari sebelum berlaku. Jika Anda tidak menyetujui perubahan material tersebut, Anda dapat berhenti menggunakan Layanan sebelum tanggal berlakunya. Penggunaan berkelanjutan setelah tanggal berlaku dianggap sebagai persetujuan.",
            "Perubahan tidak berlaku surut terhadap sengketa yang telah timbul sebelum tanggal berlaku.",
          ]),
        },
        {
          title: "19. Hukum yang berlaku dan penyelesaian sengketa",
          body: paras([
            "Ketentuan ini tunduk pada dan ditafsirkan menurut hukum Republik Indonesia, tanpa memperhatikan pertentangan aturan hukum.",
            "Para pihak sepakat menyelesaikan sengketa secara musyawarah dalam jangka waktu 30 hari sejak pemberitahuan sengketa tertulis. Jika musyawarah tidak mencapai kesepakatan, sengketa diselesaikan melalui pengadilan negeri yang berwenang di wilayah hukum Jakarta Selatan, kecuali hukum yang berlaku mewajibkan forum lain bagi konsumen.",
            "Masing-masing pihak tetap berhak mengajukan upaya hukum untuk melindungi hak kekayaan intelektualnya atau menuntut ganti rugi atas pelanggaran kerahasiaan di pengadilan yang berwenang.",
          ]),
        },
        {
          title: "20. Ketentuan umum",
          body: paras([
            "Ketentuan ini beserta Kebijakan Privasi, Kebijakan Refund, dan ketentuan tambahan yang dirujuk merupakan keseluruhan perjanjian antara Anda dan kami mengenai Layanan, dan menggantikan perjanjian sebelumnya mengenai hal yang sama.",
            "Jika suatu ketentuan dinyatakan tidak sah atau tidak dapat dilaksanakan, ketentuan tersebut akan disesuaikan seperlunya agar sah dan dapat dilaksanakan, sedangkan ketentuan lainnya tetap berlaku.",
            "Kegagalan kami menegakkan suatu ketentuan tidak dianggap sebagai pelepasan hak kami untuk menegakkannya di kemudian hari. Anda tidak dapat mengalihkan perjanjian ini tanpa persetujuan tertulis kami; kami dapat mengalihkannya kepada pihak yang meneruskan usaha kami dengan pemberitahuan kepada Anda.",
            "Komunikasi elektronik melalui email dan pemberitahuan di dashboard memenuhi syarat tertulis yang disyaratkan hukum. Kami berupaya menjaga aksesibilitas halaman ini sesuai pedoman WCAG 2.1 Level AA; kendala akses dapat dilaporkan ke alamat dukungan.",
          ]),
        },
        {
          title: "21. Hubungi kami",
          body: (
            <p>
              Pertanyaan, pemberitahuan sengketa, atau permintaan terkait ketentuan ini dapat dikirim ke{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>.
              Halaman{" "}
              <Link href="/kontak" className="font-medium text-green-700 underline-offset-2 hover:underline">Kontak</Link>{" "}
              memuat cara menghubungi kami untuk semua keperluan.
            </p>
          ),
        },
      ]}
    />
  );
}

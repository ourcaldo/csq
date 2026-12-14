// Kebijakan Refund for Attcos. Monthly Polar subscriptions: cancel anytime
// with access until period end; refunds only for service failure, duplicate
// or erroneous charges. Conservative defaults; flagged to the owner in the
// session report as needing their sign-off.
import type { ReactNode } from "react";
import { LegalPage } from "@/components/legal";
import { SUPPORT_EMAIL } from "@/lib/brand";

const DESCRIPTION =
  "Kebijakan pengembalian dana Attcos: cara pembatalan langganan bulanan, kapan refund diberikan, dan bagaimana proses pengajuannya.";

function p(children: ReactNode) {
  return <p>{children}</p>;
}

export default function RefundPage() {
  return (
    <LegalPage
      kicker="Legal"
      title="Kebijakan Refund"
      lede="Langganan Attcos bersifat bulanan dan dapat dihentikan kapan saja. Halaman ini menjelaskan kapan pembayaran dapat dikembalikan dan bagaimana mengajukannya."
      description={DESCRIPTION}
      path="/refund"
      sections={[
        {
          title: "1. Pembatalan langganan",
          body: (
            <>
              {p("Anda dapat berhenti berlangganan kapan saja dari dashboard. Pembatalan berlaku pada akhir periode berjalan: Anda tetap dapat menggunakan layanan sampai tanggal itu, dan tidak ada penagihan baru setelahnya.")}
              {p("Paket gratis tidak melibatkan pembayaran sehingga tidak ada dana yang perlu dikembalikan.")}
            </>
          ),
        },
        {
          title: "2. Kapan refund diberikan",
          body: (
            <>
              {p("Kami mengembalikan pembayaran apabila:")}
              <ul className="list-disc space-y-1 pl-5 text-sm md:text-base">
                <li>terjadi pemotongan ganda atau pemotongan karena kesalahan teknis di sisi kami;</li>
                <li>layanan tidak dapat digunakan sama sekali sepanjang periode berjalan karena kelalaian kami, dan gangguan tersebut tidak terselesaikan dalam waktu yang wajar;</li>
                <li>Anda baru saja membayar dan belum memakai layanan pada periode tersebut, dan mengajukan pembatalan dalam 7 hari sejak pembayaran.</li>
              </ul>
              {p("Di luar ketiga kondisi tersebut, pembayaran untuk periode yang sudah berjalan atau sebagian terpakai tidak kami kembalikan; gunakan pembatalan agar tidak ada penagihan berikutnya.")}
            </>
          ),
        },
        {
          title: "3. Cara mengajukan refund",
          body: (
            <>
              <p>
                Kirim pengajuan ke{" "}
                <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-green-700 underline-offset-2 hover:underline">{SUPPORT_EMAIL}</a>{" "}
                dari email akun Anda, dengan nama workspace, tanggal dan jumlah pembayaran, serta penjelasan singkat alasannya. Kami dapat meminta informasi tambahan seperlunya.
              </p>
            </>
          ),
        },
        {
          title: "4. Proses dan waktu",
          body: (
            <>
              {p("Pengajuan ditinjau paling lama 7 hari kerja sejak diterima. Bila disetujui, dana dikembalikan lewat metode pembayaran semula melalui pemroses pembayaran kami (Polar), dengan waktu tempuh mengikuti metode tersebut, umumnya 5 sampai 14 hari kerja.")}
              {p("Refund menutup langganan untuk periode yang direfund.")}
            </>
          ),
        },
        {
          title: "5. Perubahan kebijakan",
          body: (
            <>
              {p("Kebijakan ini dapat diperbarui sewaktu-waktu; versi yang berlaku adalah yang tercantum di halaman ini pada saat pengajuan diajukan.")}
            </>
          ),
        },
      ]}
    />
  );
}

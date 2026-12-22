export type ConnectChannelKey = "whatsapp" | "whatsapp-pribadi";

export type ConnectStep = {
  title: string;
  body: string;
  image?: string;
  marker?: "number" | "warning" | "success";
};

type EmbeddedSignupConfig = {
  key: "whatsapp";
  kind: "embedded_signup";
  title: string;
  steps: ConnectStep[];
};

type BaileysPairingConfig = {
  key: "whatsapp-pribadi";
  kind: "baileys_pairing";
  title: string;
};

export type ConnectFlowConfig = EmbeddedSignupConfig | BaileysPairingConfig;

export const CHANNEL_OPTIONS: Array<{
  key: ConnectChannelKey;
  label: string;
  tag: string;
  tagCls: string;
  desc: string;
  cta: string;
}> = [
  {
    key: "whatsapp",
    label: "WhatsApp Business API (Official)",
    tag: "Direkomendasikan",
    tagCls: "bg-emerald-50 text-emerald-700",
    desc: "Integrasi resmi via Meta Cloud API. Stabil untuk volume pesan tinggi dan bebas risiko pemblokiran.",
    cta: "Konfigurasi API",
  },
  {
    key: "whatsapp-pribadi",
    label: "WhatsApp Pribadi",
    tag: "Instan",
    tagCls: "bg-zinc-100 text-zinc-600",
    desc: "Gunakan nomor WhatsApp reguler atau Business yang sudah ada - pindai kode QR, atau pakai kode pairing 8 karakter yang diketik di ponsel.",
    cta: "Lanjut",
  },
];

export const CONNECT_FLOWS = {
  whatsapp: {
    key: "whatsapp",
    kind: "embedded_signup",
    title: "Hubungkan WhatsApp",
    steps: [
      {
        title: "Tambahkan Info Bisnis Anda",
        body: "Pilih akun business manager atau buat akun baru. Jika kolom website masih kosong, isi dengan tautan landing page bisnis Anda. Catatan: metode ini memakai WhatsApp Business API, jadi nomor tidak dapat lagi dipakai di aplikasi WhatsApp di ponsel. Cadangkan kontak penting terlebih dahulu.",
        image: "/images/connect/step1.png",
        marker: "number",
      },
      {
        title: "Buat Akun WhatsApp Business",
        body: "Masukkan nama bisnis yang akan ditampilkan di WhatsApp Business.",
        image: "/images/connect/step2.png",
        marker: "number",
      },
      {
        title: "Masukkan Nomor Telepon",
        body: "Anda akan menerima kode OTP melalui SMS. Jika belum diterima, periksa kembali atau coba opsi Panggilan Telepon.",
        image: "/images/connect/step3.png",
        marker: "number",
      },
      {
        title: "Jika Ini Terjadi...",
        body: "Layanan ini memakai WhatsApp Business API. Anda hanya dapat menghubungkan nomor yang saat ini tidak terhubung ke WhatsApp atau WA Business di perangkat Anda. Jika sudah terhubung, hapus akun WhatsApp di Pengaturan - Akun - Hapus Akun. Kami menyarankan memakai nomor baru.",
        image: "/images/connect/step4.png",
        marker: "warning",
      },
      {
        title: "Selamat! Saluran Anda Berhasil Dibuat",
        body: "Saluran WhatsApp Anda sudah terhubung dan siap menerima percakapan. Atur nama saluran dan agent AI di halaman Saluran.",
        image: "/images/connect/step5.png",
        marker: "success",
      },
    ],
  },
  "whatsapp-pribadi": {
    key: "whatsapp-pribadi",
    kind: "baileys_pairing",
    title: "Hubungkan WhatsApp Pribadi",
  },
} satisfies Record<ConnectChannelKey, ConnectFlowConfig>;

export function parseConnectChannelKey(
  value: string | string[] | undefined
): ConnectChannelKey | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === "whatsapp" || raw === "whatsapp-pribadi") return raw;
  return null;
}

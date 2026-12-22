export type ConnectChannelKey = "whatsapp";

export type ConnectFlowConfig = {
  key: ConnectChannelKey;
  title: string;
  intro: string;
  steps: string[];
  cta: string;
  manualCta: string;
};

export const CONNECT_FLOWS: Record<ConnectChannelKey, ConnectFlowConfig> = {
  whatsapp: {
    key: "whatsapp",
    title: "Hubungkan WhatsApp",
    intro: "Ikuti langkah berikut untuk menghubungkan nomor WhatsApp Business Anda.",
    steps: [
      "Siapkan nomor WhatsApp Business dan akses ke akun Meta Business Anda.",
      "Klik tombol di bawah. Jendela Meta akan terbuka di jendela terpisah.",
      "Pilih atau buat akun WhatsApp Business, lalu selesaikan pendaftaran sampai menekan Finish.",
      "Kembali ke halaman ini. ATTCos akan menyelesaikan koneksi secara otomatis.",
    ],
    cta: "Hubungkan WhatsApp",
    manualCta: "Atur manual dengan kredensial sendiri",
  },
};

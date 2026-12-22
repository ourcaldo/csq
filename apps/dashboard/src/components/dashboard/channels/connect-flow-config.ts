export type ConnectChannelKey = "whatsapp" | "whatsapp-pribadi";

export type ConnectStep = {
  title: string;
  body: string;
};

type EmbeddedSignupConfig = {
  key: "whatsapp";
  kind: "embedded_signup";
  title: string;
  intro: string;
  steps: ConnectStep[];
  cta: string;
};

type BaileysPairingConfig = {
  key: "whatsapp-pribadi";
  kind: "baileys_pairing";
  title: string;
  intro: string;
};

export type ConnectFlowConfig = EmbeddedSignupConfig | BaileysPairingConfig;

export const CHANNEL_OPTIONS: Array<{
  key: ConnectChannelKey;
  label: string;
}> = [
  { key: "whatsapp", label: "WhatsApp Business API (Official)" },
  { key: "whatsapp-pribadi", label: "WhatsApp Pribadi" },
];

export const CONNECT_FLOWS = {
  whatsapp: {
    key: "whatsapp",
    kind: "embedded_signup",
    title: "Hubungkan WhatsApp",
    intro:
      "Ikuti langkah berikut untuk menghubungkan nomor WhatsApp Business Anda.",
    steps: [
      {
        title: "Siapkan akun Meta Business",
        body: "Pastikan Anda memiliki akses ke akun Meta Business dan nomor WhatsApp Business yang akan dihubungkan.",
      },
      {
        title: "Buka jendela Meta",
        body: "Klik tombol di bawah. Jendela Meta akan terbuka di jendela terpisah.",
      },
      {
        title: "Pilih atau buat akun WhatsApp Business",
        body: "Selesaikan pendaftaran di jendela Meta sampai menekan Finish.",
      },
      {
        title: "Kembali ke ATTCos",
        body: "ATTCos akan menyelesaikan koneksi secara otomatis.",
      },
    ],
    cta: "Hubungkan WhatsApp",
  },
  "whatsapp-pribadi": {
    key: "whatsapp-pribadi",
    kind: "baileys_pairing",
    title: "Hubungkan WhatsApp Pribadi",
    intro:
      "Tautkan WhatsApp di ponsel Anda dengan memindai kode QR atau memakai kode pairing.",
  },
} satisfies Record<ConnectChannelKey, ConnectFlowConfig>;

export function parseConnectChannelKey(
  value: string | string[] | undefined
): ConnectChannelKey | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === "whatsapp" || raw === "whatsapp-pribadi") return raw;
  return null;
}

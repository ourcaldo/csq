import type { GetServerSideProps } from "next";
import Link from "next/link";
import { useRouter } from "next/router";
import { withAuth } from "@attcos/core/lib/auth";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { EmbeddedSignupFlow } from "@/components/dashboard/channels/embedded-signup-flow";
import { WhatsAppPribadiFlow } from "@/components/dashboard/channels/whatsapp-pribadi-flow";
import {
  CONNECT_FLOWS,
  parseConnectChannelKey,
  type ConnectChannelKey,
} from "@/components/dashboard/channels/connect-flow-config";

type SaluranBaruProps = {
  metaAppId: string;
  metaEsConfigId: string;
  channel: ConnectChannelKey | null;
};

export default function SaluranBaruPage({
  metaAppId,
  metaEsConfigId,
  channel,
}: SaluranBaruProps) {
  const router = useRouter();

  function goBack() {
    void router.push("/dashboard/saluran");
  }

  function openSetup(channelId: string) {
    void router.push(`/dashboard/saluran?setup=${encodeURIComponent(channelId)}`);
  }

  if (!channel) {
    return (
      <DashboardShell title="Tambah Saluran">
        <div className="mx-auto w-full max-w-xl py-10 text-center">
          <h2 className="text-base font-semibold text-slate-900">
            Jenis saluran tidak ditemukan
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Pilih jenis saluran dari halaman Saluran.
          </p>
          <Link
            href="/dashboard/saluran"
            className="mt-4 inline-flex rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white hover:bg-green-700"
          >
            Kembali ke Saluran
          </Link>
        </div>
      </DashboardShell>
    );
  }

  const config = CONNECT_FLOWS[channel];

  if (config.kind === "embedded_signup") {
    return (
      <DashboardShell title={config.title} flush>
        <div className="scrollbar-slim min-h-0 flex-1 overflow-y-auto">
          <EmbeddedSignupFlow
            metaAppId={metaAppId}
            metaEsConfigId={metaEsConfigId}
            canAct
            onClose={goBack}
            onOpenSetup={(result) => openSetup(result.channelId)}
          />
        </div>
      </DashboardShell>
    );
  }

  return (
    <DashboardShell title={config.title}>
      <WhatsAppPribadiFlow onBack={goBack} onOpenSetup={openSetup} />
    </DashboardShell>
  );
}

export const getServerSideProps: GetServerSideProps<SaluranBaruProps> = withAuth<
  SaluranBaruProps
>(
  async (ctx) => {
    const channel = parseConnectChannelKey(ctx.query.channel);
    const metaAppId = process.env.META_APP_ID?.trim() ?? "";
    const metaEsConfigId =
      process.env.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() ?? "";
    return { props: { metaAppId, metaEsConfigId, channel } };
  },
  { requiredPermission: "saluran.tambah" }
);

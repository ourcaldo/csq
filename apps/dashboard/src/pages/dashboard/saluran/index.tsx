import { useEffect, useMemo, useRef, useState } from "react";
import type { GetServerSideProps } from "next";
import Link from "next/link";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import {
  Archive,
  ArrowClockwise,
  CaretRight,
  CheckCircle,
  CloudArrowUp,
  Copy,
  DeviceMobile,
  DotsThreeVertical,
  Gear,
  MagnifyingGlass,
  PaperPlaneRight,
  PaperPlaneTilt,
  Plugs,
  Plus,
  QrCode,
  Robot,
  ShieldCheck,
  Trash,
  Users,
  Warning,
  WhatsappLogo,
  X,
} from "@phosphor-icons/react";
import { QRCodeSVG } from "qrcode.react";
import { withAuth, getSSRSession } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { useEntitlements } from "@/components/dashboard/entitlements-context";
import { apiFetch, apiSend } from "@/lib/api-client";
import { embeddedSignupEventSchema, loadFacebookSdk } from "@/lib/facebook-sdk";
import { useApi } from "@/hooks/use-api";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";
import { AgentPicker } from "@/components/dashboard/channels/agent-picker";
import { Field } from "@/components/dashboard/channels/field";
import { Toast } from "@/components/dashboard/channels/toast";
import { ChannelAccessPanel } from "@/components/dashboard/channels/access-panel";
import {
  EMPTY_CLOUD,
  type AgentItem,
  type ChannelView,
  type CloudForm,
  type ConnectResult,
  type Provider,
  type ToastState,
} from "@/components/dashboard/channels/types";
import { cn } from "@attcos/ui/lib/utils";

// Channels page - redesign 2026-11-18 (docs/demo/new/gemini-code-...html):
// breadcrumb header with seat counter, collapsible global webhook config,
// 4 filter tabs (Semua/Terhubung/Terputus/Diarsipkan) + search, zinc-styled
// channel cards with overflow menus, 3-step add wizard, and per-action
// confirm modals. Every flow is a modal - nothing renders at page bottom.

function errMsg(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

type FilterTab = "all" | "connected" | "disconnected" | "archived";

export default function SaluranPage({
  webhookUrl,
  verifyToken,
  metaAppId,
  metaEsConfigId,
}: SaluranProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const isOwner = !!session?.user?.isOwner;
  const canConfig =
    isOwner || !!session?.user?.permissions?.includes("saluran.ubah");
  const canAdd =
    isOwner || !!session?.user?.permissions?.includes("saluran.tambah");
  const { data: channelsData, loading, error: fetchError, refresh } =
    useApi<{ items: ChannelView[] }>("/api/dashboard/channels?includeArchived=1");
  // The shared add/reconnect/edit dialog: any of the three grants opens it;
  // the API re-checks the exact permission per flow.
  const canAct =
    canAdd || canConfig || (channelsData?.items ?? []).some((c) => c.canManage);
  const entitlements = useEntitlements();

  const { data: agentsData } = useApi<{ items: AgentItem[] }>(
    "/api/dashboard/agents"
  );

  const channels = channelsData?.items ?? [];
  const allAgents = agentsData?.items ?? [];
  const activeAgents = allAgents.filter((a) => a.status === "ACTIVE");
  const agentName = useMemo(() => {
    const m = new Map(
      (agentsData?.items ?? []).map((a) => [
        a.id,
        a.status === "ACTIVE"
          ? a.name
          : `${a.name} (${a.status === "PAUSED" ? "Dijeda" : "Draft"})`,
      ])
    );
    return (id: string | null) => (id ? m.get(id) ?? null : null);
  }, [agentsData]);

  // ── View state ──
  const [filter, setFilter] = useState<FilterTab>("all");
  const [platformFilter, setPlatformFilter] = useState<"all" | Provider>("all");
  const [search, setSearch] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [testOpen, setTestOpen] = useState<string | null>(null);
  // PRD 29: which channel's access panel is open.
  const [accessFor, setAccessFor] = useState<string | null>(null);

  // ── Modal state ──
  const [modal, setModal] = useState<
    "add" | "setup" | "qr" | "disconnect" | "archive" | "delete" | null
  >(null);
  const [setupTab, setSetupTab] = useState<"dasar" | "akses" | "koneksi">("dasar");
  const [addStep, setAddStep] = useState<1 | 2 | 3 | 4>(1);
  const [target, setTarget] = useState<ChannelView | null>(null);
  const [newChannelId, setNewChannelId] = useState<string | null>(null);

  const [agentId, setAgentId] = useState("");
  useEffect(() => {
    if (modal === "add" && !agentId && activeAgents[0]) setAgentId(activeAgents[0].id);
  }, [activeAgents, agentId, modal]);

  const [cloudForm, setCloudForm] = useState<CloudForm>(EMPTY_CLOUD);
  const [byoLabel, setByoLabel] = useState("");
  function setCloud(patch: Partial<CloudForm>) {
    setCloudForm((f) => ({ ...f, ...patch }));
  }
  const [manualOpen, setManualOpen] = useState(false);
  const [esLoading, setEsLoading] = useState(false);
  const [esCode, setEsCode] = useState<string | null>(null);
  const [esInfo, setEsInfo] = useState<{ wabaId: string; phoneNumberId: string } | null>(null);
  const esSubmittingRef = useRef(false);

  const [connecting, setConnecting] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [tos, setTos] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [qrAt, setQrAt] = useState<number | null>(null);
  const [qrChannelId, setQrChannelId] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const deadPolls = useRef(0);
  // PRD 34: phone-number pairing code mode. pairMode rides on both the add
  // wizard (step 3) and the Tautkan Ulang modal; pairNumber is the number
  // being linked (prefilled from the channel when reconnecting).
  const [pairMode, setPairMode] = useState<"QR" | "CODE">("QR");
  const [pairNumber, setPairNumber] = useState("");
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [codeAt, setCodeAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [testTo, setTestTo] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showToast(msg: string, tone: "success" | "error" = "success") {
    setToast({ msg, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2800);
  }

  // Close the open dropdown on any outside click / Escape.
  useEffect(() => {
    if (!menuFor) return;
    function close() {
      setMenuFor(null);
    }
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menuFor]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenuFor(null);
        setModal(null);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // ── Pairing poll: runs while ANY Baileys pairing is pending (add flow or
  // reconnect), for both methods - the worker streams the current QR or
  // pairing code into the command result.
  useEffect(() => {
    if (!qrChannelId || (!qr && !pairCode)) return;
    let active = true;
    const tick = async () => {
      try {
        const state = await apiFetch<{ qr: string | null; code: string | null; open: boolean }>(
          `/api/dashboard/channels/${qrChannelId}/qr`
        );
        if (!active) return;
        if (state.open) {
          deadPolls.current = 0;
          setQr(null);
          setQrAt(null);
          setPairCode(null);
          setCodeAt(null);
          setModal(null);
          refresh();
          showToast("Saluran terhubung.");
        } else if (state.qr || state.code) {
          deadPolls.current = 0;
          if (state.qr) {
            setQr(state.qr);
            setQrAt((prev) => prev ?? Date.now());
          }
          if (state.code) {
            setPairCode(state.code);
            setCodeAt((prev) => prev ?? Date.now());
          }
        } else if (++deadPolls.current >= 2) {
          deadPolls.current = 0;
          setQr(null);
          setQrAt(null);
          setPairCode(null);
          setCodeAt(null);
          setModalError("Sesi pairing berakhir. Klik tombol pairing untuk memulai ulang.");
        }
      } catch {
        /* ignore transient poll errors */
      }
    };
    void tick();
    const t = setInterval(tick, 3000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [qrChannelId, qr, pairCode, refresh]);

  // 1s tick while a pairing code is on screen, for the validity countdown
  // (WhatsApp expires the code server-side; ~3 minutes is the observed value,
  // not a protocol guarantee).
  useEffect(() => {
    if (!pairCode) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [pairCode]);

  const qrStale = qrAt !== null && Date.now() - qrAt > 60_000;
  const codeLeftSec = codeAt ? Math.max(0, 180 - Math.floor((now - codeAt) / 1000)) : 0;

  // Embedded Signup session logging: Meta posts the WABA and phone number IDs
  // to the parent window via postMessage. The code arrives separately in the
  // FB.login callback.
  useEffect(() => {
    if (modal !== "add" || addStep !== 2) return;
    function onMessage(event: MessageEvent) {
      if (!event.origin.endsWith("facebook.com")) return;
      if (typeof event.data !== "string") return;
      let json: unknown;
      try {
        json = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = embeddedSignupEventSchema.safeParse(json);
      if (!parsed.success) return;
      const payload = parsed.data;
      if (payload.event === "FINISH") {
        const wabaId = payload.data?.waba_id ?? payload.data?.waba_ids?.[0];
        const phoneNumberId = payload.data?.phone_number_id;
        if (wabaId && phoneNumberId) {
          setEsInfo({ wabaId, phoneNumberId });
        } else {
          setModalError("Data WABA atau nomor tidak diterima dari Meta.");
          setEsLoading(false);
        }
      } else if (payload.event === "CANCEL") {
        setModalError("Pendaftaran dibatalkan sebelum selesai.");
        setEsLoading(false);
      } else if (payload.event === "ERROR") {
        setModalError(
          payload.data?.error_message ?? "Meta melaporkan kesalahan saat pendaftaran."
        );
        setEsLoading(false);
      } else if (payload.event?.startsWith("FINISH")) {
        setModalError("Alur WhatsApp Business app belum didukung. Gunakan nomor Cloud API.");
        setEsLoading(false);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [modal, addStep]);

  useEffect(() => {
    if (!esCode || !esInfo || esSubmittingRef.current) return;
    esSubmittingRef.current = true;
    void finishEmbeddedSignup(esCode, esInfo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [esCode, esInfo]);

  // ── Flow openers ──
  function openAdd() {
    setModal("add");
    setAddStep(1);
    setNewChannelId(null);
    setAgentId("");
    setTos(false);
    setByoLabel("");
    setCloudForm(EMPTY_CLOUD);
    setManualOpen(false);
    setEsLoading(false);
    setEsCode(null);
    setEsInfo(null);
    esSubmittingRef.current = false;
    setQr(null);
    setQrAt(null);
    setPairMode("QR");
    setPairNumber("");
    setPairCode(null);
    setCodeAt(null);
    setModalError(null);
  }

  function pickProvider(p: Provider) {
    setAddStep(p === "CLOUD_API" ? 2 : 3);
    setModalError(null);
  }

  function openSetup(channel: ChannelView) {
    setTarget(channel);
    setModal("setup");
    setSetupTab("dasar");
    setModalError(null);
    setCloudForm({ ...EMPTY_CLOUD, label: channel.label });
    setAgentId(channel.agentId ?? "");
  }

  async function saveChannelSetup() {
    if (!target) return;
    const label = cloudForm.label.trim();
    if (!label) {
      setModalError("Isi nama saluran terlebih dahulu.");
      return;
    }
    setConnecting(true);
    setModalError(null);
    try {
      await apiSend(`/api/dashboard/channels/${target.id}`, "PATCH", {
        label,
        agentId: agentId || null,
      });
      setModal(null);
      refresh();
      showToast("Pengaturan saluran disimpan.");
    } catch (e) {
      setModalError(errMsg(e, "Gagal menyimpan pengaturan."));
    } finally {
      setConnecting(false);
    }
  }

  function openReconnect(channel: ChannelView) {
    setTarget(channel);
    setModal("qr");
    setModalError(null);
    setQr(null);
    setQrAt(null);
    setPairMode("QR");
    setPairNumber(channel.phoneNumber ?? "");
    setPairCode(null);
    setCodeAt(null);
  }

  function openConfirm(kind: "disconnect" | "archive" | "delete", channel: ChannelView) {
    setTarget(channel);
    setModal(kind);
    setModalError(null);
  }

  // ── Actions ──
  async function connectCloud() {
    setConnecting(true);
    setModalError(null);
    try {
      await apiSend<ConnectResult>("/api/dashboard/channels/connect", "POST", {
        provider: "CLOUD_API",
        label: cloudForm.label.trim(),
        agentId: agentId || undefined,
        config: {
          phoneNumberId: cloudForm.phoneNumberId.trim(),
          token: cloudForm.token.trim(),
          appSecret: cloudForm.appSecret.trim(),
          businessAccountId: cloudForm.businessAccountId.trim() || undefined,
        },
      });
      setModal(null);
      refresh();
      showToast("Saluran Meta Cloud API berhasil diverifikasi & terhubung.");
    } catch (e) {
      setModalError(errMsg(e, "Gagal menyambungkan."));
    } finally {
      setConnecting(false);
    }
  }

  async function launchEmbeddedSignup() {
    if (!metaAppId || !metaEsConfigId) {
      setModalError("Embedded Signup belum dikonfigurasi di server.");
      return;
    }
    setModalError(null);
    setEsCode(null);
    setEsInfo(null);
    esSubmittingRef.current = false;
    setEsLoading(true);
    try {
      const fb = await loadFacebookSdk(metaAppId);
      fb.login(
        (response) => {
          const code = response.authResponse?.code;
          if (code) {
            setEsCode(code);
          } else {
            setModalError("Login Facebook dibatalkan atau tidak selesai.");
            setEsLoading(false);
          }
        },
        {
          config_id: metaEsConfigId,
          response_type: "code",
          override_default_response_type: true,
          extras: { setup: {} },
        }
      );
    } catch (e) {
      setModalError(errMsg(e, "Gagal membuka Embedded Signup."));
      setEsLoading(false);
    }
  }

  async function finishEmbeddedSignup(
    code: string,
    info: { wabaId: string; phoneNumberId: string }
  ) {
    setConnecting(true);
    setEsLoading(true);
    setModalError(null);
    try {
      const res = await apiSend<ConnectResult>("/api/dashboard/channels/connect", "POST", {
        provider: "CLOUD_API",
        label: "Saluran WhatsApp",
        config: {},
        embeddedSignup: {
          code,
          wabaId: info.wabaId,
          phoneNumberId: info.phoneNumberId,
        },
      });
      setNewChannelId(res.channelId);
      setCloudForm({ ...EMPTY_CLOUD, label: "Saluran WhatsApp" });
      setAddStep(4);
      refresh();
    } catch (e) {
      setModalError(errMsg(e, "Pendaftaran Embedded Signup gagal."));
    } finally {
      setConnecting(false);
      setEsLoading(false);
    }
  }

  async function savePostConnect() {
    if (!newChannelId) return;
    const label = cloudForm.label.trim();
    if (!label) {
      setModalError("Isi nama channel terlebih dahulu.");
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      await apiSend(`/api/dashboard/channels/${newChannelId}`, "PATCH", {
        label,
        ...(agentId ? { agentId } : {}),
      });
      setModal(null);
      setNewChannelId(null);
      refresh();
      showToast("Saluran terhubung dan pengaturan disimpan.");
    } catch (e) {
      setModalError(errMsg(e, "Gagal menyimpan pengaturan saluran."));
    } finally {
      setBusy(false);
    }
  }

  async function connectByo() {
    setConnecting(true);
    setModalError(null);
    if (pairMode === "QR") {
      setQr(null);
      setQrAt(null);
    } else {
      setPairCode(null);
      setCodeAt(null);
    }
    try {
      const res = await apiSend<ConnectResult>(
        "/api/dashboard/channels/connect",
        "POST",
        {
          provider: "BAILEYS",
          ...(modal === "qr" && target ? { channelId: target.id } : {}),
          label: (modal === "qr" ? (target?.label ?? "") : byoLabel).trim(),
          agentId: agentId || undefined,
          config: { tosAcknowledged: true },
          ...(pairMode === "CODE" ? { method: "CODE", pairingNumber: pairNumber.trim() } : {}),
        }
      );
      if (res.qr) {
        setQr(res.qr);
        setQrAt(Date.now());
      }
      if (res.code) {
        setPairCode(res.code);
        setCodeAt(Date.now());
      }
      setQrChannelId(res.channelId);
      refresh();
    } catch (e) {
      setModalError(errMsg(e, "Gagal memulai sambungan."));
    } finally {
      setConnecting(false);
    }
  }

  async function rotateVerifyToken() {
    if (
      !window.confirm(
        "Rotasi Verify Token? Token lama langsung tidak berlaku dan webhook Meta Anda berhenti terverifikasi sampai token baru ditempel di Meta App Dashboard."
      )
    ) {
      return;
    }
    setRotating(true);
    try {
      await apiSend("/api/dashboard/channels/rotate-webhook-token", "POST");
      showToast("Verify Token diputar. Tempel token baru di Meta App Dashboard.");
      router.replace(router.asPath);
    } catch (e) {
      showToast(errMsg(e, "Gagal memutar token."), "error");
    } finally {
      setRotating(false);
    }
  }

  async function confirmAction() {
    if (!target) return;
    setBusy(true);
    setModalError(null);
    const kind = modal;
    try {
      if (kind === "disconnect") {
        await apiSend(`/api/dashboard/channels/disconnect?id=${target.id}`, "POST");
        showToast("Koneksi saluran diputuskan.");
      } else if (kind === "archive") {
        await apiSend(`/api/dashboard/channels/archive?id=${target.id}`, "POST");
        showToast("Saluran dipindahkan ke arsip.");
      } else if (kind === "delete") {
        await apiSend(`/api/dashboard/channels/delete?id=${target.id}`, "POST");
        showToast("Saluran telah dihapus permanen.");
      }
      setModal(null);
      setTarget(null);
      refresh();
    } catch (e) {
      setModalError(errMsg(e, "Aksi gagal."));
    } finally {
      setBusy(false);
    }
  }

  async function sendTest(id: string) {
    const to = (testTo[id] ?? "").trim();
    if (!to) {
      showToast("Masukkan nomor tujuan terlebih dahulu", "error");
      return;
    }
    setTesting(id);
    try {
      await apiSend(`/api/dashboard/channels/test?id=${id}`, "POST", { to });
      showToast(`Pesan uji terkirim ke ${to}`);
      setTestTo((p) => ({ ...p, [id]: "" }));
      setTestOpen(null);
    } catch (e) {
      showToast(errMsg(e, "Pesan uji gagal terkirim."), "error");
    } finally {
      setTesting(null);
    }
  }

  // ── Derived list state ──
  const archived = channels.filter((c) => c.archivedAt);
  const live = channels.filter((c) => !c.archivedAt);
  const connectedCount = live.filter((c) => c.status === "CONNECTED").length;
  const cloudCount = live.filter((c) => c.provider === "CLOUD_API").length;
  const baileysCount = live.filter((c) => c.provider === "BAILEYS").length;
  const filtered = channels
    .filter((c) => platformFilter === "all" || c.provider === platformFilter)
    .filter((c) => {
      if (c.archivedAt && filter !== "archived") return false;
      if (filter === "connected") return c.status === "CONNECTED" && !c.archivedAt;
      if (filter === "disconnected") return c.status !== "CONNECTED" && !c.archivedAt;
      if (filter === "archived") return !!c.archivedAt;
      return true;
    })
    .filter((c) => {
      const q = search.toLowerCase().trim();
      if (!q) return true;
      const haystack = `${c.label} ${c.phoneNumber ?? ""} ${c.externalId ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });

  const seatLimit = entitlements?.channelLimit ?? null;
  const seatUsed = entitlements?.usage.channels ?? connectedCount;

  const addTitles: Record<1 | 2 | 3 | 4, [string, string]> = {
    1: ["Tambah Saluran Baru", "Pilih metode koneksi nomor WhatsApp Anda"],
    2: ["Hubungkan WhatsApp Business API", "Sambungkan nomor resmi lewat Facebook Embedded Signup"],
    3: ["Tautkan Nomor WhatsApp", "Pindai kode QR atau gunakan kode pairing 8 karakter"],
    4: ["Saluran Terhubung", "Atur nama channel dan agent yang membalas"],
  };

  const platformItems: { key: "all" | Provider; label: string; count: number; icon: React.ReactNode }[] = [
    { key: "all", label: "Semua Platform", count: live.length, icon: <WhatsappLogo size={15} /> },
    { key: "CLOUD_API", label: "Meta Cloud API", count: cloudCount, icon: <CloudArrowUp size={15} /> },
    { key: "BAILEYS", label: "Perangkat Tertaut", count: baileysCount, icon: <DeviceMobile size={15} /> },
  ];

  const statusItems: { key: FilterTab; label: string; count: number; dot: string }[] = [
    { key: "connected", label: "Terhubung", count: connectedCount, dot: "bg-green-500" },
    { key: "disconnected", label: "Terputus", count: live.length - connectedCount, dot: "bg-amber-500" },
    { key: "archived", label: "Diarsipkan", count: archived.length, dot: "bg-slate-400" },
  ];

  const setupTabs: Array<{ key: "dasar" | "akses" | "koneksi"; label: string }> = [
    { key: "dasar", label: "Dasar" },
    ...(isOwner ? [{ key: "akses" as const, label: "Akses" }] : []),
    { key: "koneksi", label: "Koneksi" },
  ];

  return (
    <DashboardShell title="Saluran" flush>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-50/40">
        <section className="shrink-0 border-b border-slate-200 bg-white px-4 py-4 md:px-6">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div className="min-w-0">
              <div className="mb-0.5 flex items-center gap-1.5 text-[11.5px] font-medium text-slate-400">
                <span>Pengaturan</span>
                <CaretRight size={10} className="text-slate-300" />
                <span className="text-slate-600">Saluran WhatsApp</span>
              </div>
              <h1 className="text-[22px] font-bold leading-tight tracking-tight text-slate-900">
                Saluran
              </h1>
              <p className="mt-0.5 text-[13.5px] text-slate-500">
                Kelola nomor WhatsApp bisnis maupun perangkat tertaut dalam satu dashboard.
                Setiap saluran memiliki agent AI tersendiri.
              </p>
            </div>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center xl:flex-nowrap">
              {seatLimit !== null && (
                <div className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      seatUsed >= seatLimit ? "bg-amber-500" : "bg-green-500"
                    )}
                  />
                  <span className="tabular-nums">
                    {seatUsed} / {seatLimit}
                  </span>
                  Kursi Aktif
                </div>
              )}
              <div className="relative w-full sm:w-64">
                <MagnifyingGlass
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama atau nomor..."
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-[13px] text-slate-800 placeholder:text-slate-400 transition focus:border-slate-400 focus:outline-none"
                />
              </div>
              <button
                onClick={openAdd}
                disabled={!canAdd}
                className="inline-flex h-10 w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-[13px] font-semibold text-white shadow-sm transition hover:bg-slate-800 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                <Plus size={16} />
                <span>Tambah Saluran</span>
              </button>
            </div>
          </div>
        </section>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
          <aside className="w-full shrink-0 border-b border-slate-200 bg-white lg:w-64 lg:border-b-0 lg:border-r">
            <div className="scrollbar-slim p-3 lg:max-h-full lg:overflow-y-auto lg:p-4">
              <div className="flex gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
                {platformItems.map((item) => {
                  const active = platformFilter === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setPlatformFilter(item.key)}
                      className={cn(
                        "flex shrink-0 items-center justify-between gap-3 rounded-lg px-3 py-2 text-[13px] transition lg:w-full",
                        active
                          ? "bg-slate-100 font-semibold text-slate-900"
                          : "font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      )}
                    >
                      <span className="flex items-center gap-2.5 whitespace-nowrap">
                        <span
                          className={cn(
                            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
                            item.key === "CLOUD_API"
                              ? "bg-blue-50 text-blue-600"
                              : item.key === "BAILEYS"
                                ? "bg-green-600 text-white"
                                : "bg-slate-100 text-slate-600"
                          )}
                        >
                          {item.icon}
                        </span>
                        <span>{item.label}</span>
                      </span>
                      <span
                        className={cn(
                          "inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
                          active
                            ? "border border-slate-200 bg-white text-slate-700"
                            : "bg-slate-100 text-slate-500"
                        )}
                      >
                        {item.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="my-3 hidden border-t border-slate-100 lg:block" />

              <div className="mt-2.5 lg:mt-0">
                <p className="mb-2 hidden px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 lg:block">
                  Status Saluran
                </p>
                <div className="flex gap-1.5 overflow-x-auto lg:flex-col lg:gap-0.5 lg:overflow-visible">
                  {statusItems.map((item) => {
                    const active = filter === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setFilter(active ? "all" : item.key)}
                        className={cn(
                          "flex shrink-0 items-center justify-between gap-2.5 rounded-lg px-3 py-1.5 text-[12.5px] transition lg:w-full",
                          active
                            ? "bg-slate-100 font-semibold text-slate-900"
                            : "font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                        )}
                      >
                        <span className="flex items-center gap-2 whitespace-nowrap">
                          <span className={cn("h-2 w-2 rounded-full", item.dot)} />
                          <span>{item.label}</span>
                        </span>
                        <span className="text-[11.5px] font-semibold tabular-nums text-slate-500">
                          {item.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="my-3 hidden border-t border-slate-100 lg:block" />
              <p className="mt-2 hidden px-3 text-[11px] leading-relaxed text-slate-400 lg:block">
                {seatLimit !== null
                  ? `${seatUsed} / ${seatLimit} kursi aktif terpakai`
                  : "Kelola koneksi WhatsApp dari satu tempat."}
              </p>
            </div>
          </aside>

          <main className="min-h-0 flex-1 overflow-y-auto bg-slate-50/40 p-4 md:p-6">
            <div className="mx-auto max-w-6xl space-y-3.5">
              {fetchError && <p className="text-sm text-destructive">{fetchError}</p>}

              {!canAdd && !canConfig && !channels.some((c) => c.canManage) && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
                  Anda tidak memiliki izin mengelola saluran. Anda melihat dalam mode
                  baca-saja.
                </p>
              )}

              {loading && <LoadingSkeleton rows={2} />}

              {!loading &&
                filtered.map((c) => (
                  <ChannelCard
                    key={c.id}
                    channel={c}
                    agentLabel={agentName(c.agentId)}
                    canManage={!!c.canManage}
                    canConfig={canConfig}
                    isOwner={isOwner}
                    accessOpen={accessFor === c.id}
                    onAccess={() => setAccessFor((m) => (m === c.id ? null : c.id))}
                    menuOpen={menuFor === c.id}
                    onToggleMenu={() => setMenuFor((m) => (m === c.id ? null : c.id))}
                    onTest={() => setTestOpen((t) => (t === c.id ? null : c.id))}
                    testOpen={testOpen === c.id}
                    testValue={testTo[c.id] ?? ""}
                    onTestValue={(v) => setTestTo((p) => ({ ...p, [c.id]: v }))}
                    testing={testing === c.id}
                    onSendTest={() => void sendTest(c.id)}
                    onEdit={() => openSetup(c)}
                    onReconnect={() => openReconnect(c)}
                    onDisconnect={() => openConfirm("disconnect", c)}
                    onArchive={() => openConfirm("archive", c)}
                    onDelete={() => openConfirm("delete", c)}
                  />
                ))}

              {!loading && filtered.length === 0 && channels.length > 0 && (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                    <MagnifyingGlass size={22} />
                  </div>
                  <h3 className="mt-3 text-[15px] font-semibold text-slate-900">
                    Tidak ada saluran ditemukan
                  </h3>
                  <p className="mx-auto mt-1 max-w-sm text-[13px] text-slate-500">
                    Ubah filter pencarian Anda atau tambahkan nomor WhatsApp baru.
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setFilter("all");
                        setPlatformFilter("all");
                        setSearch("");
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 transition hover:bg-slate-50"
                    >
                      Tampilkan Semua
                    </button>
                    <button
                      type="button"
                      onClick={openAdd}
                      disabled={!canAdd}
                      className="rounded-lg bg-slate-900 px-3.5 py-2 text-[13px] font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
                    >
                      + Tambah Saluran
                    </button>
                  </div>
                </div>
              )}

              {!loading && channels.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                    <WhatsappLogo size={22} />
                  </div>
                  <h3 className="mt-3 text-[15px] font-semibold text-slate-900">
                    Belum ada saluran
                  </h3>
                  <p className="mx-auto mt-1 max-w-sm text-[13px] text-slate-500">
                    Tambahkan nomor WhatsApp pertama Anda untuk mulai menerima percakapan.
                  </p>
                  <button
                    type="button"
                    onClick={openAdd}
                    disabled={!canAdd}
                    className="mt-5 rounded-lg bg-slate-900 px-3.5 py-2 text-[13px] font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
                  >
                    + Tambah Saluran
                  </button>
                </div>
              )}

              {!loading && channels.length > 0 && (
                <div className="flex items-center gap-2 pt-2 text-[11.5px] text-slate-400">
                  <ShieldCheck size={14} className="shrink-0" />
                  <p>
                    Mengarsipkan saluran membebaskan kuota kursi aktif tanpa menghapus
                    riwayat percakapan. Penghapusan permanen tidak dapat dibatalkan.
                  </p>
                </div>
              )}
            </div>
          </main>
        </div>
      </div>

      {/* ═══════════ Modals ═══════════ */}

      {/* Tambah Saluran (3-step wizard) */}
      <Modal open={modal === "add"} onClose={() => setModal(null)} maxWidth="max-w-xl">
        <ModalHeader
          title={addTitles[addStep][0]}
          subtitle={addTitles[addStep][1]}
          onClose={() => setModal(null)}
        />
        <div className="p-6">
          {modalError && (
            <p className="mb-4 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-600">
              {modalError}
            </p>
          )}
          {addStep === 1 && (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <ProviderCard
                icon={<CloudArrowUp size={18} />}
                iconCls="border-blue-100 bg-blue-50 text-blue-600"
                tag="Direkomendasikan"
                tagCls="bg-emerald-50 text-emerald-700"
                title="WhatsApp Business API"
                desc="Integrasi resmi via Meta Cloud API. Stabil untuk volume pesan tinggi dan bebas risiko pemblokiran."
                cta="Konfigurasi API"
                disabled={!canAct}
                onClick={() => pickProvider("CLOUD_API")}
              />
              <ProviderCard
                icon={<QrCode size={18} />}
                iconCls="border-zinc-200 bg-zinc-50 text-zinc-700"
                tag="Instan"
                tagCls="bg-zinc-100 text-zinc-600"
                title="Tautkan Nomor (QR / Kode)"
                desc="Gunakan nomor WhatsApp reguler atau Business yang sudah ada - pindai kode QR, atau pakai kode pairing 8 karakter yang diketik di ponsel."
                cta="Lanjut"
                disabled={!canAct}
                onClick={() => pickProvider("BAILEYS")}
              />
            </div>
          )}

          {addStep === 2 && (
            <div className="space-y-4">
              <div className="space-y-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Hubungkan via Facebook (Embedded Signup)
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Pilih atau buat WABA dan nomor WhatsApp langsung di jendela Meta.
                    Token, WABA ID, dan webhook diisi otomatis.
                  </p>
                </div>
                {(!metaAppId || !metaEsConfigId) && (
                  <p className="text-xs text-amber-700">
                    Embedded Signup belum dikonfigurasi di server (META_APP_ID / META_EMBEDDED_SIGNUP_CONFIG_ID).
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void launchEmbeddedSignup()}
                  disabled={connecting || esLoading || !canAct || !metaAppId || !metaEsConfigId}
                  className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
                >
                  {esLoading ? "Menghubungkan ke Meta..." : "Sambungkan dengan Facebook"}
                </button>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  Jendela Meta akan terbuka. Selesaikan pendaftaran sampai tombol
                  Continue/Finish, lalu kembali ke halaman ini.
                </p>
              </div>
              {manualOpen && (
                <>
                  <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-slate-400">
                    <span className="h-px flex-1 bg-slate-200" />
                    Atur manual
                    <span className="h-px flex-1 bg-slate-200" />
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field
                      label="Nama Label Saluran"
                      value={cloudForm.label}
                      onChange={(v) => setCloud({ label: v })}
                      hint="mis. Sales Utama"
                      disabled={!canAct}
                    />
                    <AgentPicker
                      agents={activeAgents}
                      value={agentId}
                      onChange={setAgentId}
                      disabled={!canAct}
                    />
                  </div>
                  <Field
                    label="Phone Number ID"
                    value={cloudForm.phoneNumberId}
                    onChange={(v) => setCloud({ phoneNumberId: v })}
                    hint="103xxxxxxxxxx"
                    disabled={!canAct}
                  />
                  <Field
                    label="Permanent Access Token"
                    value={cloudForm.token}
                    onChange={(v) => setCloud({ token: v })}
                    hint="EAAG..."
                    disabled={!canAct}
                    type="password"
                  />
                  <Field
                    label="App Secret"
                    value={cloudForm.appSecret}
                    onChange={(v) => setCloud({ appSecret: v })}
                    hint="Wajib - dari aplikasi Meta Anda (App Dashboard > Settings > Basic)"
                    disabled={!canAct}
                    type="password"
                  />
                  <Field
                    label="WhatsApp Business Account ID (WABA ID)"
                    value={cloudForm.businessAccountId}
                    onChange={(v) => setCloud({ businessAccountId: v })}
                    hint="Dipakai untuk sinkron template Meta (Business Settings > WhatsApp Business Accounts)"
                    disabled={!canAct}
                  />
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <CopyField label="Callback URL" hint="HTTPS Endpoint" value={webhookUrl} />
                    <CopyField
                      label="Verify Token"
                      hint="Untuk aplikasi Meta manual"
                      value={verifyToken}
                      onRotate={canConfig ? () => void rotateVerifyToken() : undefined}
                      rotating={rotating}
                    />
                  </div>
                </>
              )}
              <div className="flex items-center justify-between border-t border-slate-100 pt-4">
                <button
                  onClick={() => setAddStep(1)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Kembali
                </button>
                {manualOpen ? (
                  <button
                    onClick={() => void connectCloud()}
                    disabled={connecting || !canAct || !cloudForm.appSecret.trim()}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {connecting ? "Memverifikasi..." : "Verifikasi & Sambungkan"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setManualOpen(true)}
                    className="text-xs font-medium text-slate-500 underline underline-offset-2 hover:text-slate-900"
                  >
                    Atur manual dengan kredensial sendiri
                  </button>
                )}
              </div>
            </div>
          )}

          {addStep === 3 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field
                  label="Nama Label Saluran"
                  value={byoLabel}
                  onChange={setByoLabel}
                  hint="mis. Support Cabang"
                  disabled={!canAct}
                />
                <AgentPicker
                  agents={activeAgents}
                  value={agentId}
                  onChange={setAgentId}
                  disabled={!canAct}
                />
              </div>
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-800">
                <Warning size={16} weight="fill" className="mt-0.5 shrink-0 text-amber-600" />
                <p>
                  Metode perangkat tertaut menggunakan protokol non-resmi.
                  Hindari pengiriman pesan massal (blast) agresif untuk
                  mencegah pembatasan akun oleh WhatsApp.
                </p>
              </div>
              <PairingMethodSwitch
                mode={pairMode}
                onChange={(m) => {
                  setPairMode(m);
                  setModalError(null);
                }}
                disabled={!canAct}
              />
              {pairMode === "QR" ? (
                <div className="flex flex-col items-center gap-4 rounded-xl border border-zinc-200 bg-zinc-50/60 p-4 sm:flex-row">
                  <div className="flex h-32 w-32 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-300 shadow-xs">
                    {qr ? (
                      <QRCodeSVG value={qr} size={110} level="M" />
                    ) : (
                      <QrCode size={56} />
                    )}
                  </div>
                  <div className="space-y-1.5 text-xs text-zinc-600">
                    <p className="font-semibold text-zinc-900">Langkah Pemindaian:</p>
                    <ol className="list-decimal space-y-1 pl-4 text-zinc-500">
                      <li>Klik tombol <strong>Generate Kode QR</strong> di bawah.</li>
                      <li>Buka WhatsApp di ponsel &rarr; <strong>Perangkat Tertaut</strong>.</li>
                      <li>Arahkan kamera ke layar; status akan aktif otomatis.</li>
                    </ol>
                    {qrStale && (
                      <p className="text-amber-600">Scan belum terdeteksi setelah 1 menit. Coba lagi.</p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/60 p-4">
                  <Field
                    label="Nomor WhatsApp yang akan ditautkan"
                    value={pairNumber}
                    onChange={setPairNumber}
                    hint="mis. 6285231695940 (tanpa + atau spasi)"
                    disabled={!canAct}
                  />
                  <PairingCodePanel code={pairCode} leftSec={codeLeftSec} onCopy={() => {
                    if (pairCode) {
                      void navigator.clipboard.writeText(pairCode);
                      showToast("Kode pairing disalin");
                    }
                  }} />
                  <p className="text-xs leading-relaxed text-zinc-500">
                    Di ponsel: buka <strong>WhatsApp</strong> &rarr;{" "}
                    <strong>Perangkat Tertaut</strong> &rarr;{" "}
                    <strong>Tautkan perangkat</strong> &rarr;{" "}
                    <strong>Tautkan dengan nomor telepon</strong>, lalu masukkan kode di atas.
                  </p>
                </div>
              )}
              <label className="flex items-start gap-2 text-xs text-zinc-600">
                <input
                  type="checkbox"
                  checked={tos}
                  disabled={!canAct}
                  onChange={(e) => setTos(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                />
                <span>
                  Saya memahami risiko penggunaan metode perangkat tertaut dan
                  menyetujui ketentuan layanan.
                </span>
              </label>
              <div className="flex items-center justify-between border-t border-zinc-100 pt-4">
                <button
                  onClick={() => setAddStep(1)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                >
                  Kembali
                </button>
                <button
                  onClick={() => void connectByo()}
                  disabled={connecting || !canAct || !tos || (pairMode === "CODE" && !pairNumber.trim())}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {connecting
                    ? "Membuat sesi..."
                    : pairMode === "CODE"
                      ? "Buat Kode Pairing"
                      : "Generate Kode QR"}
                </button>
              </div>
            </div>
          )}

          {addStep === 4 && (
            <div className="space-y-4">
              <div className="flex items-start gap-2 text-xs text-green-700">
                <CheckCircle size={16} weight="fill" className="mt-0.5 shrink-0 text-green-600" />
                <span>
                  Nomor WhatsApp berhasil terhubung. Sekarang atur nama channel dan
                  agent yang membalas pesan.
                </span>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field
                  label="Nama Channel"
                  value={cloudForm.label}
                  onChange={(v) => setCloud({ label: v })}
                  hint="mis. Sales Utama"
                  disabled={!canAct}
                />
                <AgentPicker
                  agents={activeAgents}
                  value={agentId}
                  onChange={setAgentId}
                  disabled={!canAct}
                />
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-zinc-100 pt-4">
                <button
                  type="button"
                  onClick={() => setModal(null)}
                  className="rounded-lg border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                >
                  Atur Nanti
                </button>
                <button
                  type="button"
                  onClick={() => void savePostConnect()}
                  disabled={busy || !canAct || !cloudForm.label.trim()}
                  className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                >
                  {busy ? "Menyimpan..." : "Simpan & Selesai"}
                </button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Pengaturan Saluran */}
      <Modal open={modal === "setup"} onClose={() => setModal(null)} maxWidth="max-w-2xl">
        <ModalHeader
          title="Pengaturan Saluran"
          subtitle={`${target?.label ?? ""}${target?.phoneNumber ? ` (+${target.phoneNumber.replace(/^\+/, "")})` : ""}`}
          onClose={() => setModal(null)}
        />
        {target && (
          <>
            <div className="flex items-center gap-6 border-b border-slate-100 px-6">
              {setupTabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setSetupTab(t.key)}
                  className={cn(
                    "relative pb-2 pt-3 text-sm font-medium transition-colors",
                    setupTab === t.key
                      ? "text-green-700"
                      : "text-slate-500 hover:text-slate-800"
                  )}
                >
                  {t.label}
                  {setupTab === t.key && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-green-600" />
                  )}
                </button>
              ))}
            </div>

            <div className="space-y-4 p-6">
              {modalError && (
                <p className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-600">
                  {modalError}
                </p>
              )}

              {setupTab === "dasar" && (
                <div className="space-y-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <Robot size={16} className="text-green-600" />
                      <p className="text-sm font-semibold text-slate-900">Agent AI</p>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">
                      Pilih agent yang membalas sebelum percakapan ditangani tim
                      manusia. Pilih Nonaktif agar AI tidak membalas pesan.
                    </p>
                    <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <AgentPicker
                        agents={allAgents}
                        value={agentId}
                        onChange={setAgentId}
                        disabled={!canAct}
                        allowNone
                        label="Agent AI"
                      />
                      <Field
                        label="Nama Saluran"
                        value={cloudForm.label}
                        onChange={(v) => setCloud({ label: v })}
                        disabled={!canAct}
                      />
                    </div>
                    <Link
                      href="/dashboard/agents"
                      className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-green-700 underline underline-offset-2 hover:text-green-800"
                    >
                      Kelola Agent
                    </Link>
                  </div>

                  <div className="border-t border-slate-100 pt-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="max-w-md">
                        <div className="flex items-center gap-2">
                          <Users size={16} className="text-green-600" />
                          <p className="text-sm font-semibold text-slate-900">Akses Tim</p>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-500">
                          Atur peran dan anggota yang dapat melihat, membalas, dan
                          mengelola saluran ini.
                        </p>
                      </div>
                      {isOwner ? (
                        <button
                          type="button"
                          onClick={() => setSetupTab("akses")}
                          className="inline-flex h-8 items-center rounded-lg border border-green-200 bg-green-50 px-3 text-xs font-semibold text-green-700 transition hover:bg-green-100"
                        >
                          Atur Akses
                        </button>
                      ) : (
                        <p className="text-xs text-slate-500">
                          Hanya pemilik yang dapat mengatur akses saluran.
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="border-t border-slate-100 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="max-w-md">
                        <p className="text-sm font-semibold text-slate-900">Status Koneksi</p>
                        <p className="mt-1 text-xs leading-relaxed text-slate-500">
                          Koneksi, tautkan ulang, dan hapus saluran dikelola dari
                          halaman Saluran.
                        </p>
                      </div>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
                          target.archivedAt
                            ? "bg-slate-100 text-slate-600"
                            : target.status === "CONNECTED"
                              ? "bg-green-50 text-green-700"
                              : "bg-amber-50 text-amber-700"
                        )}
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            target.archivedAt
                              ? "bg-slate-400"
                              : target.status === "CONNECTED"
                                ? "bg-green-500"
                                : "bg-amber-500"
                          )}
                        />
                        {target.archivedAt
                          ? "Diarsipkan"
                          : target.status === "CONNECTED"
                            ? "Terhubung"
                            : "Terputus"}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {setupTab === "akses" && isOwner && (
                <ChannelAccessPanel
                  channelId={target.id}
                  channelLabel={target.label}
                  isBaileys={target.provider === "BAILEYS"}
                  plain
                />
              )}

              {setupTab === "koneksi" && (
                <div>
                  <dl className="divide-y divide-slate-100 text-sm">
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="text-slate-500">Provider</dt>
                      <dd className="font-medium text-slate-900">
                        {target.provider === "CLOUD_API" ? "Meta Cloud API" : "Perangkat Tertaut"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="text-slate-500">Nomor WhatsApp</dt>
                      <dd className="font-medium text-slate-900">
                        {target.phoneNumber
                          ? `+${target.phoneNumber.replace(/^\+/, "")}`
                          : "Belum pernah pairing"}
                      </dd>
                    </div>
                    {target.provider === "CLOUD_API" && (
                      <div className="flex items-center justify-between gap-4 py-2.5">
                        <dt className="text-slate-500">Phone Number ID</dt>
                        <dd className="break-all font-mono text-xs text-slate-900">
                          {target.externalId ?? "-"}
                        </dd>
                      </div>
                    )}
                    {target.provider === "CLOUD_API" && target.wabaId && (
                      <div className="flex items-center justify-between gap-4 py-2.5">
                        <dt className="text-slate-500">WABA ID</dt>
                        <dd className="break-all font-mono text-xs text-slate-900">
                          {target.wabaId}
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="text-slate-500">Channel ID</dt>
                      <dd className="break-all font-mono text-xs text-slate-900">
                        {target.id}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-xs leading-relaxed text-slate-500">
                    Untuk memutuskan koneksi, menautkan ulang perangkat, mengirim
                    pesan uji, atau menghapus saluran, gunakan menu di halaman
                    Saluran.
                  </p>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 px-6 py-4">
              <button
                type="button"
                onClick={() => setModal(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Tutup
              </button>
              {setupTab === "dasar" && (
                <button
                  type="button"
                  onClick={() => void saveChannelSetup()}
                  disabled={connecting || !canAct || !cloudForm.label.trim()}
                  className="rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-green-700 disabled:opacity-50"
                >
                  {connecting ? "Menyimpan..." : "Simpan Perubahan"}
                </button>
              )}
            </div>
          </>
        )}
      </Modal>

      {/* QR Reconnect */}
      <Modal open={modal === "qr"} onClose={() => setModal(null)} maxWidth="max-w-sm">
        <ModalHeader
          title="Tautkan Ulang Perangkat"
          subtitle={`${target?.label ?? ""}${target?.phoneNumber ? ` (+${target.phoneNumber.replace(/^\+/, "")})` : ""}`}
          onClose={() => setModal(null)}
        />
        <div className="flex flex-col items-center p-6 text-center">
          {modalError && (
            <p className="mb-4 w-full rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-700">
              {modalError}
            </p>
          )}
          <PairingMethodSwitch
            mode={pairMode}
            onChange={(m) => {
              setPairMode(m);
              setModalError(null);
            }}
            disabled={!canAct}
          />
          {pairMode === "QR" ? (
            <>
              <div className="mt-4 flex h-48 w-48 items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-50 text-zinc-300">
                {qr ? (
                  <QRCodeSVG value={qr} size={170} level="M" />
                ) : (
                  <QrCode size={64} />
                )}
              </div>
              <p className="mt-4 text-xs leading-relaxed text-zinc-500">
                Buka aplikasi WhatsApp di ponsel Anda, masuk ke{" "}
                <strong>Perangkat Tertaut</strong>, lalu pindai kode QR di atas.
              </p>
            </>
          ) : (
            <div className="mt-4 w-full space-y-3 text-left">
              <Field
                label="Nomor WhatsApp yang akan ditautkan"
                value={pairNumber}
                onChange={setPairNumber}
                hint="mis. 6285231695940 (tanpa + atau spasi)"
                disabled={!canAct}
              />
              <PairingCodePanel code={pairCode} leftSec={codeLeftSec} onCopy={() => {
                if (pairCode) {
                  void navigator.clipboard.writeText(pairCode);
                  showToast("Kode pairing disalin");
                }
              }} />
              <p className="text-xs leading-relaxed text-zinc-500">
                Di ponsel: <strong>WhatsApp</strong> &rarr;{" "}
                <strong>Perangkat Tertaut</strong> &rarr;{" "}
                <strong>Tautkan perangkat</strong> &rarr;{" "}
                <strong>Tautkan dengan nomor telepon</strong>, lalu masukkan kode di atas.
              </p>
            </div>
          )}
          <button
            onClick={() => void connectByo()}
            disabled={connecting || !canAct || (pairMode === "CODE" && !pairNumber.trim())}
            className="mt-5 w-full rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {connecting
              ? "Memuat ulang..."
              : pairMode === "CODE"
                ? pairCode
                  ? "Buat Kode Baru"
                  : "Buat Kode Pairing"
                : "Tampilkan Kode QR"}
          </button>
        </div>
      </Modal>

      {/* Confirm modals: delete / archive / disconnect */}
      <Modal
        open={modal === "disconnect" || modal === "archive" || modal === "delete"}
        onClose={() => setModal(null)}
        maxWidth="max-w-md"
      >
        <div className="p-6">
          {modalError && (
            <p className="mb-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-600">
              {modalError}
            </p>
          )}
          {modal === "delete" ? (
            <>
              <div className="flex h-10 w-10 items-center justify-center rounded-full border border-red-100 bg-red-50 text-red-600">
                <Warning size={20} />
              </div>
              <h3 className="mt-4 text-base font-semibold text-zinc-900">Hapus Saluran Permanen?</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
                Seluruh riwayat percakapan, log pesan, dan kampanye pada saluran
                ini akan dihapus <strong>secara permanen</strong> dan tidak dapat
                dipulihkan. Gunakan fitur <strong>Arsipkan</strong> jika Anda
                masih membutuhkan datanya.
              </p>
            </>
          ) : (
            <>
              <h3 className="text-base font-semibold text-zinc-900">
                {modal === "disconnect" ? "Putuskan Koneksi Saluran?" : "Arsipkan Saluran?"}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
                {modal === "disconnect"
                  ? "Saluran akan berhenti mengirim maupun menerima pesan hingga Anda menyambungkannya kembali. Seluruh riwayat chat tetap tersimpan."
                  : "Saluran akan dinonaktifkan dan disembunyikan dari daftar utama, namun seluruh data percakapan tetap aman tersimpan dan kuota kursi paket Anda akan dibebaskan."}
              </p>
            </>
          )}
          <div className="mt-6 flex justify-end gap-2">
            <button
              onClick={() => setModal(null)}
              className="rounded-lg border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Batal
            </button>
            <button
              onClick={() => void confirmAction()}
              disabled={busy}
              className={cn(
                "rounded-lg px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50",
                modal === "delete"
                  ? "bg-red-600 hover:bg-red-700"
                  : "bg-zinc-900 hover:bg-zinc-800"
              )}
            >
              {busy
                ? "Memproses..."
                : modal === "delete"
                  ? "Ya, Hapus Permanen"
                  : modal === "disconnect"
                    ? "Putuskan"
                    : "Arsipkan Saluran"}
            </button>
          </div>
        </div>
      </Modal>

      <Toast toast={toast} />
    </DashboardShell>
  );
}

// ── Sub-components ──

// PRD 34: method switch for the Baileys pairing dialog (scan QR vs phone
// number pairing code). Used by both the add wizard (step 3) and Tautkan
// Ulang.
function PairingMethodSwitch(props: {
  mode: "QR" | "CODE";
  onChange: (mode: "QR" | "CODE") => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex w-full rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-xs font-medium">
      {(["QR", "CODE"] as const).map((m) => (
        <button
          key={m}
          type="button"
          disabled={props.disabled}
          onClick={() => props.onChange(m)}
          className={cn(
            "flex-1 rounded-md px-3 py-1.5 transition-colors",
            props.mode === m
              ? "bg-zinc-900 text-white shadow-xs"
              : "text-zinc-600 hover:bg-zinc-100 disabled:opacity-50"
          )}
        >
          {m === "QR" ? "Pindai QR" : "Kode Pairing"}
        </button>
      ))}
    </div>
  );
}

// PRD 34: the 8-character pairing code with copy button and validity
// countdown. WhatsApp expires the code server-side (~3 minutes observed).
function PairingCodePanel(props: {
  code: string | null;
  leftSec: number;
  onCopy: () => void;
}) {
  if (!props.code) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-200 bg-white p-4 text-center text-xs text-zinc-400">
        Kode pairing akan muncul di sini setelah dibuat.
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
      <div>
        <p className="font-mono text-2xl font-bold tracking-[0.2em] text-emerald-800">
          {props.code}
        </p>
        <p className="mt-0.5 text-[11px] text-emerald-700">
          {props.leftSec > 0
            ? `Berlaku sekitar ${Math.ceil(props.leftSec / 60)} menit lagi`
            : "Kemungkinan kedaluwarsa - buat kode baru"}
        </p>
      </div>
      <button
        type="button"
        onClick={props.onCopy}
        className="shrink-0 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50"
      >
        <span className="inline-flex items-center gap-1">
          <Copy size={12} /> Salin
        </span>
      </button>
    </div>
  );
}

function CopyField(props: {
  label: string;
  hint: string;
  value: string;
  onRotate?: () => void;
  rotating?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <label className="text-xs font-medium text-zinc-600">{props.label}</label>
        <span className="text-[11px] text-zinc-400">{props.hint}</span>
      </div>
      <div className="flex items-center justify-between rounded-lg border border-zinc-200 bg-white px-3 py-2 transition focus-within:border-zinc-400">
        <code className="truncate font-mono text-xs text-zinc-700 select-all">
          {props.value}
        </code>
        <div className="ml-2 flex shrink-0 items-center gap-1">
          {props.onRotate && (
            <button
              onClick={props.onRotate}
              disabled={props.rotating}
              title="Rotasi token"
              aria-label="Rotasi token"
              className="inline-flex items-center rounded p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
            >
              <ArrowClockwise size={14} className={props.rotating ? "animate-spin" : undefined} />
            </button>
          )}
          <button
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
            onClick={() => {
              void navigator.clipboard.writeText(props.value).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              });
            }}
          >
            {copied ? (
              <CheckCircle size={14} weight="bold" className="text-emerald-600" />
            ) : (
              <Copy size={14} />
            )}
            <span className={copied ? "text-emerald-600" : ""}>
              {copied ? "Tersalin" : "Salin"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

type ChannelCardProps = {
  channel: ChannelView;
  agentLabel: string | null;
  // PRD 29: KELOLA grant on this channel (QR/test/disconnect) vs the
  // role-level config permission (konfigurasi/archive).
  canManage: boolean;
  canConfig: boolean;
  // Access-grant panel (owner-only, PRD 29 section 6.1).
  isOwner: boolean;
  accessOpen: boolean;
  onAccess: () => void;
  menuOpen: boolean;
  onToggleMenu: () => void;
  testOpen: boolean;
  testValue: string;
  onTestValue: (v: string) => void;
  testing: boolean;
  onSendTest: () => void;
  onTest: () => void;
  onEdit: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  onArchive: () => void;
  onDelete: () => void;
};

function ChannelCard(props: ChannelCardProps) {
  const c = props.channel;
  const [idCopied, setIdCopied] = useState(false);
  const connected = c.status === "CONNECTED";
  const archived = !!c.archivedAt;
  const shortId = c.id.length > 20 ? `${c.id.slice(0, 13)}...${c.id.slice(-4)}` : c.id;

  return (
    <article
      className={cn(
        "rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-slate-300/80 hover:shadow-[0_4px_12px_rgba(15,23,42,0.06)] sm:px-5 sm:py-4",
        archived && "opacity-75"
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div
            className={cn(
              "relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full shadow-sm",
              archived
                ? "bg-slate-100 text-slate-500"
                : connected
                  ? "bg-green-600 text-white"
                  : "bg-slate-100 text-slate-600"
            )}
          >
            {c.provider === "CLOUD_API" ? (
              <CloudArrowUp size={20} />
            ) : (
              <DeviceMobile size={20} />
            )}
            {!archived && (
              <span
                className={cn(
                  "absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white",
                  connected ? "bg-green-500" : "bg-amber-500"
                )}
              />
            )}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold leading-snug text-slate-900">
                {c.label}
              </h2>
              {archived ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                  <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                  Diarsipkan
                </span>
              ) : connected ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-medium text-green-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
                  Terhubung
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  Terputus
                </span>
              )}
              <span
                className={cn(
                  "rounded-md px-2 py-0.5 text-[11px] font-medium",
                  c.provider === "CLOUD_API"
                    ? "bg-blue-50 text-blue-700"
                    : "bg-slate-100 text-slate-600"
                )}
              >
                {c.provider === "CLOUD_API" ? "Meta Cloud API" : "Perangkat Tertaut"}
              </span>
            </div>

            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-slate-500">
              <span>WhatsApp Business</span>
              <span className="text-slate-300">|</span>
              {c.phoneNumber ? (
                <span className="font-medium tabular-nums text-slate-600">
                  +{c.phoneNumber.replace(/^\+/, "")}
                </span>
              ) : (
                <span>Belum pernah pairing</span>
              )}
              <span className="hidden text-slate-300 sm:inline">|</span>
              <button
                type="button"
                title="Salin Channel ID"
                onClick={() => {
                  void navigator.clipboard.writeText(c.id).then(() => {
                    setIdCopied(true);
                    setTimeout(() => setIdCopied(false), 1800);
                  });
                }}
                className="inline-flex items-center gap-1 font-mono text-[11.5px] text-slate-400 transition hover:text-slate-700"
              >
                <span>ID: {shortId}</span>
                {idCopied ? (
                  <CheckCircle size={11} weight="bold" className="text-green-600" />
                ) : (
                  <Copy size={11} />
                )}
              </button>
            </div>
          </div>
        </div>

        {!archived && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 self-start sm:flex-nowrap">
            {connected ? (
              <button
                onClick={props.onTest}
                disabled={!props.canManage}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
              >
                <PaperPlaneTilt size={14} className="text-slate-400" />
                <span>Kirim Test</span>
              </button>
            ) : (
              <button
                onClick={props.onReconnect}
                disabled={!props.canManage}
                className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-[12.5px] font-semibold text-white shadow-sm transition hover:bg-green-700 disabled:opacity-50"
              >
                <QrCode size={14} />
                <span>Tautkan Ulang</span>
              </button>
            )}

            <button
              onClick={props.onEdit}
              disabled={!props.canConfig}
              className="inline-flex items-center gap-1.5 rounded-lg border border-green-200 bg-green-50 px-2.5 py-1.5 text-[12px] font-semibold text-green-700 transition hover:bg-green-100 disabled:opacity-50"
            >
              <Gear size={14} />
              <span>Pengaturan Saluran</span>
            </button>

            <div className="relative">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  props.onToggleMenu();
                }}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-slate-400 transition hover:border-slate-200 hover:bg-slate-50 hover:text-slate-700 disabled:opacity-50"
                aria-label="Opsi lainnya"
                disabled={!(props.canManage || props.canConfig)}
              >
                <DotsThreeVertical size={16} />
              </button>
              {props.menuOpen && (
                <div className="absolute right-0 z-20 mt-1.5 w-48 origin-top-right rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                  {props.isOwner && (
                    <button
                      onClick={props.onAccess}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Users size={14} className="text-slate-500" /> Atur Akses
                    </button>
                  )}
                  {connected && (
                    <button
                      onClick={props.onDisconnect}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Plugs size={14} className="text-slate-500" /> Putuskan Koneksi
                    </button>
                  )}
                  <button
                    onClick={props.onArchive}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <Archive size={14} className="text-slate-500" /> Arsipkan Saluran
                  </button>
                  <div className="my-1 border-t border-slate-100" />
                  <button
                    onClick={props.onDelete}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-red-600 hover:bg-red-50"
                  >
                    <Trash size={14} /> Hapus Permanen
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={props.onEdit}
          disabled={!props.canConfig}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:opacity-50"
        >
          <Robot size={12} className="text-slate-400" />
          Agent AI:
          <span className={cn("ml-0.5 font-medium", props.agentLabel ? "text-slate-900" : "text-slate-500")}>
            {props.agentLabel ?? "Belum Diatur"}
          </span>
        </button>

        {c.wabaId && (
          <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-500">
            WABA: {c.wabaId}
          </span>
        )}

        {c.provider === "CLOUD_API" && c.externalId && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(c.externalId ?? "");
            }}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-1 font-mono text-[11px] text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
            title="Klik untuk menyalin Phone Number ID"
          >
            Phone ID: {c.externalId}
          </button>
        )}

        {!archived && !connected && c.provider === "BAILEYS" && (
          <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11.5px] font-medium text-amber-800">
            <Warning size={12} className="text-amber-600" />
            Sesi QR berakhir, perlu tautkan ulang
          </span>
        )}
      </div>

      {props.testOpen && connected && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex flex-1 items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-slate-600">
                Kirim pesan uji ke:
              </span>
              <input
                type="tel"
                value={props.testValue}
                onChange={(e) => props.onTestValue(e.target.value)}
                placeholder="6281290088999"
                className="w-full max-w-xs rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={props.onTest}
                className="rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-800"
              >
                Batal
              </button>
              <button
                onClick={props.onSendTest}
                disabled={props.testing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-green-700 disabled:opacity-50"
              >
                <PaperPlaneRight size={13} />
                {props.testing ? "Mengirim..." : "Kirim Sekarang"}
              </button>
            </div>
          </div>
        </div>
      )}

      {props.accessOpen && props.isOwner && (
        <ChannelAccessPanel
          channelId={c.id}
          channelLabel={c.label}
          isBaileys={c.provider === "BAILEYS"}
        />
      )}
    </article>
  );
}

function ProviderCard(props: {
  icon: React.ReactNode;
  iconCls: string;
  tag: string;
  tagCls: string;
  title: string;
  desc: string;
  cta: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className="group flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-4 text-left transition hover:border-zinc-900 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
    >
      <div>
        <div className="mb-3 flex items-center justify-between">
          <div
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-lg border",
              props.iconCls
            )}
          >
            {props.icon}
          </div>
          <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", props.tagCls)}>
            {props.tag}
          </span>
        </div>
        <p className="text-sm font-semibold text-zinc-900">{props.title}</p>
        <p className="mt-1 text-xs leading-relaxed text-zinc-500">{props.desc}</p>
      </div>
      <div className="mt-4 flex items-center gap-1 text-xs font-medium text-zinc-900 transition-transform group-hover:translate-x-0.5">
        <span>{props.cta}</span>
      </div>
    </button>
  );
}

function Modal(props: {
  open: boolean;
  onClose: () => void;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  if (!props.open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/40 p-4 backdrop-blur-[2px]"
      style={{ animation: "saluranFadeIn 0.15s ease-out" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <style>{`@keyframes saluranFadeIn { from { opacity: 0 } to { opacity: 1 } }
@keyframes saluranPanelIn { from { transform: scale(0.97) translateY(4px) } to { transform: scale(1) translateY(0) } }`}</style>
      <div
        className={cn(
          "max-h-[calc(100vh-2rem)] w-full overflow-y-auto rounded-2xl border border-zinc-200 bg-white shadow-2xl",
          props.maxWidth ?? "max-w-lg"
        )}
        style={{ animation: "saluranPanelIn 0.15s cubic-bezier(0.16, 1, 0.3, 1)" }}
      >
        {props.children}
      </div>
    </div>
  );
}

function ModalHeader(props: {
  title: string;
  subtitle?: string;
  onClose: () => void;
}) {
  return (
    <div className="flex items-center justify-between border-b border-zinc-100 px-6 py-4">
      <div>
        <h3 className="text-base font-semibold text-zinc-900">{props.title}</h3>
        {props.subtitle && <p className="text-xs text-zinc-500">{props.subtitle}</p>}
      </div>
      <button
        onClick={props.onClose}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
        aria-label="Tutup"
      >
        <X size={16} />
      </button>
    </div>
  );
}

type SaluranProps = {
  webhookUrl: string;
  verifyToken: string;
  metaAppId: string;
  metaEsConfigId: string;
};

export const getServerSideProps: GetServerSideProps<SaluranProps> = withAuth<
  SaluranProps
>(async (ctx) => {
  const apiBase = (process.env.API_URL ?? "").replace(/\/$/, "");
  const fallback = (
    process.env.NEXTAUTH_URL ?? `https://${ctx.req.headers.host}`
  ).replace(/\/$/, "");
  const webhookUrl = `${apiBase || fallback}/api/webhooks/whatsapp`;
  const metaAppId = process.env.META_APP_ID?.trim() ?? "";
  const metaEsConfigId = process.env.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() ?? "";

  // PRD 15 amendment (tenant-own-WABA): the verify token lives on the Tenant
  // row (minted at provisioning) - read it straight from the DB, no env token.
  const session = await getSSRSession(ctx);
  const tenant = session?.user.tenantId
    ? await prisma.tenant.findUnique({
        where: { id: session.user.tenantId },
        select: { webhookVerifyToken: true },
      })
    : null;
  if (!tenant) {
    return { props: { webhookUrl, verifyToken: "", metaAppId, metaEsConfigId } };
  }
  return {
    props: {
      webhookUrl,
      verifyToken: tenant.webhookVerifyToken,
      metaAppId,
      metaEsConfigId,
    },
  };
  // SEC-3 (PRD 16): channel configuration is OWNER-only (PRD 15.9).
}, { requiredPermission: "saluran.lihat" });

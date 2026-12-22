import { useEffect, useReducer, useRef, useState } from "react";
import { CheckCircle, Warning, WhatsappLogo } from "@phosphor-icons/react";
import { apiSend } from "@/lib/api-client";
import {
  isFacebookMessageOrigin,
  loadFacebookSdk,
  parseEmbeddedSignupMessage,
} from "@/lib/facebook-sdk";
import {
  classifyConnectError,
  embeddedSignupReducer,
  initialEmbeddedSignupState,
  type EmbeddedSignupError,
  type EmbeddedSignupErrorKind,
} from "@/lib/embedded-signup-flow";
import { cn } from "@attcos/ui/lib/utils";
import { CONNECT_FLOWS } from "./connect-flow-config";
import type { ConnectResult } from "./types";

type FlowProps = {
  metaAppId: string;
  metaEsConfigId: string;
  canAct: boolean;
  onBack: () => void;
  onClose: () => void;
  onOpenSetup: (result: ConnectResult) => void;
};

type ErrorCopy = {
  title: string;
  body: string;
  detail?: string;
  primary?: { label: string; action: "retry" | "close" };
  secondary?: { label: string; action: "close" };
};

function formatPhone(phoneNumber: string | null): string {
  if (!phoneNumber) return "-";
  return `+${phoneNumber.replace(/^\+/, "")}`;
}

function errorCopy(error: EmbeddedSignupError): ErrorCopy {
  const kind: EmbeddedSignupErrorKind = error.kind;
  switch (kind) {
    case "cancelled":
      return {
        title: "Pendaftaran dibatalkan",
        body: "Jendela Meta ditutup sebelum pendaftaran selesai. Tidak ada perubahan yang disimpan.",
        primary: { label: "Coba Lagi", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "missing_code":
      return {
        title: "Pendaftaran belum selesai",
        body: "Jendela Meta ditutup sebelum tombol Finish ditekan. Buka lagi pendaftaran dan tekan Finish agar akses dapat diteruskan ke ATTCos.",
        primary: { label: "Ulangi Pendaftaran", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "missing_phone":
      return {
        title: "Nomor WhatsApp belum dipilih",
        body: "Pendaftaran selesai tanpa nomor WhatsApp. Buka lagi dan pilih atau tambahkan nomor WhatsApp.",
        primary: { label: "Ulangi Pendaftaran", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "unsupported_business_app":
      return {
        title: "Nomor belum dapat dihubungkan",
        body: "Nomor yang terdaftar di aplikasi WhatsApp Business belum didukung. Gunakan nomor WhatsApp Business API.",
        primary: { label: "Ulangi Pendaftaran", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "meta_error":
      return {
        title: "Pendaftaran gagal",
        body:
          error.detail ??
          "Meta menolak pendaftaran. Periksa data lalu coba lagi.",
        primary: { label: "Coba Lagi", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "popup_blocked":
      return {
        title: "Jendela Meta tidak dapat dibuka",
        body: "Izinkan popup untuk situs ini, lalu coba lagi.",
        detail: error.detail,
        primary: { label: "Coba Lagi", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "code_expired":
      return {
        title: "Kode pendaftaran kedaluwarsa",
        body: "Kode dari Meta sudah tidak berlaku. Ulangi pendaftaran untuk mendapatkan kode baru.",
        primary: { label: "Ulangi Pendaftaran", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "post_exchange_failed":
      return {
        title: "Koneksi belum selesai",
        body: "Akun Meta sudah terhubung, tetapi ATTCos gagal menyelesaikan pendaftaran nomor. Coba lagi.",
        detail: error.detail,
        primary: { label: "Coba Lagi", action: "retry" },
        secondary: { label: "Tutup", action: "close" },
      };
    case "server_error":
      return {
        title: "Pendaftaran gagal",
        body: error.detail ?? "Pendaftaran belum berhasil. Periksa data lalu coba lagi.",
        primary: { label: "Tutup", action: "close" },
      };
  }
}

export function EmbeddedSignupFlow({
  metaAppId,
  metaEsConfigId,
  canAct,
  onBack,
  onClose,
  onOpenSetup,
}: FlowProps) {
  const config = CONNECT_FLOWS.whatsapp;
  const [state, dispatch] = useReducer(
    embeddedSignupReducer,
    initialEmbeddedSignupState
  );
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [showStallHint, setShowStallHint] = useState(false);
  const attemptRef = useRef(0);
  const submittedRef = useRef<string | null>(null);

  const locked =
    state.phase === "opening_popup" ||
    state.phase === "waiting_meta" ||
    state.phase === "processing";

  useEffect(() => {
    return () => {
      attemptRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!locked) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [locked]);

  useEffect(() => {
    if (state.phase !== "waiting_meta") {
      setConfirmCancel(false);
      setShowStallHint(false);
      return;
    }
    const t = setTimeout(() => setShowStallHint(true), 90_000);
    return () => clearTimeout(t);
  }, [state.phase]);

  useEffect(() => {
    if (state.phase !== "opening_popup") return;
    if (!metaAppId || !metaEsConfigId) {
      dispatch({
        type: "LAUNCH_FAILED",
        detail: "Embedded Signup belum dikonfigurasi di server.",
      });
      return;
    }
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    void (async () => {
      try {
        const fb = await loadFacebookSdk(metaAppId);
        if (attemptRef.current !== attempt) return;
        fb.login(
          (response) => {
            if (attemptRef.current !== attempt) return;
            const code = response.authResponse?.code;
            if (code) {
              dispatch({ type: "CODE_RECEIVED", code });
            } else {
              dispatch({ type: "LOGIN_EMPTY" });
            }
          },
          {
            config_id: metaEsConfigId,
            response_type: "code",
            override_default_response_type: true,
            extras: { setup: {} },
          }
        );
        if (attemptRef.current !== attempt) return;
        dispatch({ type: "POPUP_LAUNCHED" });
      } catch (error) {
        if (attemptRef.current !== attempt) return;
        dispatch({
          type: "LAUNCH_FAILED",
          detail:
            error instanceof Error
              ? error.message
              : "Gagal membuka jendela Meta.",
        });
      }
    })();
  }, [state.phase, metaAppId, metaEsConfigId]);

  useEffect(() => {
    if (state.phase !== "opening_popup" && state.phase !== "waiting_meta") {
      return;
    }
    function onMessage(event: MessageEvent) {
      if (!isFacebookMessageOrigin(event.origin)) return;
      const parsed = parseEmbeddedSignupMessage(event.data);
      if (!parsed) return;
      dispatch({ type: "META_EVENT", event: parsed });
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [state.phase]);

  useEffect(() => {
    if (state.phase !== "waiting_meta") return;
    const session = state.session;
    if (
      !session.loginEmpty ||
      session.code ||
      session.wabaId ||
      session.phoneNumberId
    ) {
      return;
    }
    const t = setTimeout(() => dispatch({ type: "LOGIN_EMPTY_TIMEOUT" }), 1500);
    return () => clearTimeout(t);
  }, [state]);

  const processingCode = state.phase === "processing" ? state.session.code : null;
  const processingWabaId = state.phase === "processing" ? state.session.wabaId : null;
  const processingPhoneId =
    state.phase === "processing" ? state.session.phoneNumberId : null;

  useEffect(() => {
    if (!processingCode || !processingWabaId || !processingPhoneId) return;
    const key = `${processingCode}:${processingWabaId}:${processingPhoneId}`;
    if (submittedRef.current === key) return;
    submittedRef.current = key;
    let active = true;
    void (async () => {
      try {
        const result = await apiSend<ConnectResult>(
          "/api/dashboard/channels/connect",
          "POST",
          {
            provider: "CLOUD_API",
            label: "Saluran WhatsApp",
            config: {},
            embeddedSignup: {
              code: processingCode,
              wabaId: processingWabaId,
              phoneNumberId: processingPhoneId,
            },
          }
        );
        if (!active) return;
        dispatch({ type: "CONNECT_SUCCESS", result });
      } catch (error) {
        if (!active) return;
        dispatch({
          type: "CONNECT_ERROR",
          error: classifyConnectError(error),
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [processingCode, processingWabaId, processingPhoneId]);

  function cancelAttempt() {
    attemptRef.current += 1;
    dispatch({ type: "RESET" });
    onClose();
  }

  function runErrorAction(action: "retry" | "close") {
    if (action === "retry") {
      dispatch({ type: "START" });
    } else {
      onClose();
    }
  }

  if (state.phase === "instruction") {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-green-50 text-green-600">
            <WhatsappLogo size={30} weight="fill" />
          </div>
          <h2 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">
            Petunjuk
          </h2>
          <p className="mt-2 max-w-lg text-sm leading-relaxed text-slate-500">
            {config.intro}
          </p>
        </div>

        <ol className="mt-8 space-y-0">
          {config.steps.map((step, index) => (
            <li key={step.title} className="flex items-start gap-4">
              <div className="flex flex-col items-center self-stretch">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-green-600 text-sm font-bold text-white">
                  {index + 1}
                </span>
                {index < config.steps.length - 1 && (
                  <span className="my-2 w-px flex-1 bg-slate-200" aria-hidden="true" />
                )}
              </div>
              <div
                className={cn(
                  "min-w-0 flex-1",
                  index < config.steps.length - 1
                    ? "border-b border-slate-100 pb-6 pt-1"
                    : "pb-2 pt-1"
                )}
              >
                <h3 className="text-base font-semibold text-slate-900">
                  {step.title}
                </h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-500">
                  {step.body}
                </p>
              </div>
            </li>
          ))}
        </ol>

        {(!metaAppId || !metaEsConfigId) && (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-700">
            Embedded Signup belum dikonfigurasi di server (META_APP_ID /
            META_EMBEDDED_SIGNUP_CONFIG_ID).
          </p>
        )}

        <div className="mt-8 flex flex-col items-center gap-3 border-t border-slate-200 pt-6">
          <button
            type="button"
            onClick={() => dispatch({ type: "START" })}
            disabled={!canAct || !metaAppId || !metaEsConfigId}
            className="w-full max-w-sm rounded-lg bg-green-600 px-5 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {config.cta}
          </button>
          <button
            type="button"
            onClick={onBack}
            className="text-xs font-medium text-slate-500 hover:text-slate-900"
          >
            Kembali ke Saluran
          </button>
        </div>
      </div>
    );
  }

  if (state.phase === "opening_popup") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center py-10 text-center" role="status">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-green-600 border-t-transparent" />
        <h3 className="mt-4 text-base font-semibold text-slate-900">
          Membuka jendela Meta...
        </h3>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500">
          Menyiapkan jendela pendaftaran Meta.
        </p>
      </div>
    );
  }

  if (state.phase === "waiting_meta") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center py-8 text-center" role="status">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-green-600 border-t-transparent" />
        <h3 className="mt-4 text-base font-semibold text-slate-900">
          Menunggu pendaftaran di jendela Meta
        </h3>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500">
          Selesaikan pendaftaran di jendela Meta. Jangan tutup jendela sebelum
          menekan Finish.
        </p>

        {showStallHint && (
          <p className="mt-4 max-w-sm text-xs leading-relaxed text-amber-700">
            Jika jendela Meta sudah tertutup, batalkan lalu coba lagi.
          </p>
        )}

        {confirmCancel ? (
          <div className="mt-6 w-full border-t border-slate-100 pt-4">
            <p className="text-sm font-semibold text-slate-900">
              Batalkan proses koneksi?
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Pendaftaran yang belum selesai tidak akan disimpan.
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmCancel(false)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Lanjut Menunggu
              </button>
              <button
                type="button"
                onClick={cancelAttempt}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
              >
                Ya, Batalkan
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmCancel(true)}
            className="mt-6 text-xs font-medium text-slate-500 underline underline-offset-2 hover:text-slate-900"
          >
            Batalkan
          </button>
        )}
      </div>
    );
  }

  if (state.phase === "processing") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center py-10 text-center" role="status">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-green-600 border-t-transparent" />
        <h3 className="mt-4 text-base font-semibold text-slate-900">
          Menghubungkan saluran...
        </h3>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500">
          Mohon tunggu, jangan tutup jendela ini.
        </p>
      </div>
    );
  }

  if (state.phase === "success") {
    const result = state.result;
    const label = result.label || "Saluran WhatsApp";
    const phone = formatPhone(result.phoneNumber);
    return (
      <div className="mx-auto w-full max-w-xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-green-50 text-green-600">
            <CheckCircle size={22} weight="fill" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              WhatsApp berhasil terhubung
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              {result.phoneNumber
                ? `Nomor ${phone} sudah terhubung ke ATTCos dan siap menerima pesan.`
                : `Saluran ${label} sudah terhubung ke ATTCos dan siap menerima pesan.`}
            </p>
          </div>
        </div>

        <dl className="divide-y divide-slate-100 text-sm">
          <div className="flex items-center justify-between gap-4 py-2.5">
            <dt className="text-slate-500">Nama saluran</dt>
            <dd className="font-medium text-slate-900">{label}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-2.5">
            <dt className="text-slate-500">Nomor</dt>
            <dd className="font-medium tabular-nums text-slate-900">{phone}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-2.5">
            <dt className="text-slate-500">Provider</dt>
            <dd className="font-medium text-slate-900">WhatsApp Business API</dd>
          </div>
        </dl>

        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Selesai
          </button>
          <button
            type="button"
            onClick={() => onOpenSetup(result)}
            className="rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-green-700"
          >
            Atur Saluran
          </button>
        </div>
      </div>
    );
  }

  const copy = errorCopy(state.error);
  return (
    <div className="mx-auto w-full max-w-xl space-y-4">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600">
          <Warning size={22} weight="fill" />
        </div>
        <div>
          <h3 className="text-base font-semibold text-slate-900">{copy.title}</h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">{copy.body}</p>
          {copy.detail && (
            <p className="mt-1.5 break-words text-[11px] leading-relaxed text-slate-400">
              {copy.detail}
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
        {copy.secondary && (
          <button
            type="button"
            onClick={() => runErrorAction(copy.secondary?.action ?? "close")}
            className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {copy.secondary.label}
          </button>
        )}
        {copy.primary && (
          <button
            type="button"
            onClick={() => runErrorAction(copy.primary?.action ?? "close")}
            className="rounded-lg bg-green-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-green-700"
          >
            {copy.primary.label}
          </button>
        )}
      </div>
    </div>
  );
}

import type { ConnectResult } from "../components/dashboard/channels/types";
import type { EmbeddedSignupEvent } from "./facebook-sdk";
import { ApiError } from "./api-client";

export type EmbeddedSignupErrorKind =
  | "cancelled"
  | "missing_code"
  | "missing_phone"
  | "unsupported_business_app"
  | "meta_error"
  | "popup_blocked"
  | "code_expired"
  | "post_exchange_failed"
  | "server_error";

export type EmbeddedSignupError = {
  kind: EmbeddedSignupErrorKind;
  detail?: string;
};

export type EmbeddedSignupSession = {
  code: string | null;
  wabaId: string | null;
  phoneNumberId: string | null;
  loginEmpty: boolean;
};

export type EmbeddedSignupState =
  | { phase: "instruction" }
  | { phase: "opening_popup"; session: EmbeddedSignupSession }
  | { phase: "waiting_meta"; session: EmbeddedSignupSession }
  | { phase: "processing"; session: EmbeddedSignupSession }
  | { phase: "success"; result: ConnectResult }
  | { phase: "error"; error: EmbeddedSignupError };

export type EmbeddedSignupAction =
  | { type: "START" }
  | { type: "POPUP_LAUNCHED" }
  | { type: "LAUNCH_FAILED"; detail?: string }
  | { type: "CODE_RECEIVED"; code: string }
  | { type: "META_EVENT"; event: EmbeddedSignupEvent }
  | { type: "LOGIN_EMPTY" }
  | { type: "LOGIN_EMPTY_TIMEOUT" }
  | { type: "CONNECT_SUCCESS"; result: ConnectResult }
  | { type: "CONNECT_ERROR"; error: EmbeddedSignupError }
  | { type: "RESET" };

export const initialEmbeddedSignupState: EmbeddedSignupState = {
  phase: "instruction",
};

export function classifyConnectError(error: unknown): EmbeddedSignupError {
  if (error instanceof ApiError) {
    const stage = error.details?.stage;
    if (stage === "token_exchange") {
      return { kind: "code_expired" };
    }
    if (
      stage === "phone_lookup" ||
      stage === "webhook_subscribe" ||
      stage === "phone_register" ||
      stage === "channel_save"
    ) {
      return { kind: "post_exchange_failed", detail: error.message };
    }
    return { kind: "server_error", detail: error.message };
  }
  return {
    kind: "post_exchange_failed",
    detail:
      error instanceof Error
        ? error.message
        : "Tidak dapat menghubungi server ATTCos.",
  };
}

export function emptyEmbeddedSignupSession(): EmbeddedSignupSession {
  return { code: null, wabaId: null, phoneNumberId: null, loginEmpty: false };
}

type NormalizedMetaEvent =
  | { kind: "assets"; wabaId: string | null; phoneNumberId: string | null }
  | { kind: "cancel" }
  | { kind: "error"; message?: string }
  | { kind: "unsupported" }
  | null;

export function normalizeEmbeddedSignupEvent(
  event: EmbeddedSignupEvent
): NormalizedMetaEvent {
  const name = (event.event ?? "").toUpperCase();
  if (name === "CANCEL") return { kind: "cancel" };
  if (name === "ERROR") {
    const message = event.data?.error_message;
    return { kind: "error", ...(message ? { message } : {}) };
  }
  if (name === "FINISH") {
    const wabaId = event.data?.waba_id ?? event.data?.waba_ids?.[0] ?? null;
    const phoneNumberId = event.data?.phone_number_id ?? null;
    return { kind: "assets", wabaId, phoneNumberId };
  }
  if (name.startsWith("FINISH")) return { kind: "unsupported" };
  return null;
}

function isActivePhase(
  state: EmbeddedSignupState
): state is Extract<EmbeddedSignupState, { phase: "opening_popup" | "waiting_meta" }> {
  return state.phase === "opening_popup" || state.phase === "waiting_meta";
}

function activeWithSession(
  state: EmbeddedSignupState,
  session: EmbeddedSignupSession
): EmbeddedSignupState {
  if (!isActivePhase(state)) return state;
  if (session.code && session.wabaId && session.phoneNumberId) {
    return { phase: "processing", session };
  }
  return { phase: state.phase, session };
}

export function embeddedSignupReducer(
  state: EmbeddedSignupState,
  action: EmbeddedSignupAction
): EmbeddedSignupState {
  switch (action.type) {
    case "RESET":
      return initialEmbeddedSignupState;
    case "START":
      if (state.phase !== "instruction" && state.phase !== "error") return state;
      return { phase: "opening_popup", session: emptyEmbeddedSignupSession() };
    case "POPUP_LAUNCHED":
      if (state.phase !== "opening_popup") return state;
      return activeWithSession(
        { phase: "waiting_meta", session: state.session },
        state.session
      );
    case "LAUNCH_FAILED":
      if (!isActivePhase(state)) return state;
      return {
        phase: "error",
        error: {
          kind: "popup_blocked",
          ...(action.detail ? { detail: action.detail } : {}),
        },
      };
    case "CODE_RECEIVED": {
      if (!isActivePhase(state)) return state;
      const code = action.code.trim();
      if (!code) return state;
      return activeWithSession(state, {
        ...state.session,
        code,
        loginEmpty: false,
      });
    }
    case "LOGIN_EMPTY": {
      if (!isActivePhase(state)) return state;
      if (state.session.wabaId && state.session.phoneNumberId) {
        return { phase: "error", error: { kind: "missing_code" } };
      }
      if (state.session.wabaId && !state.session.phoneNumberId) {
        return { phase: "error", error: { kind: "missing_phone" } };
      }
      return activeWithSession(state, { ...state.session, loginEmpty: true });
    }
    case "LOGIN_EMPTY_TIMEOUT": {
      if (!isActivePhase(state) || !state.session.loginEmpty) return state;
      if (state.session.wabaId && state.session.phoneNumberId) {
        return { phase: "error", error: { kind: "missing_code" } };
      }
      if (state.session.wabaId && !state.session.phoneNumberId) {
        return { phase: "error", error: { kind: "missing_phone" } };
      }
      return { phase: "error", error: { kind: "cancelled" } };
    }
    case "META_EVENT": {
      if (!isActivePhase(state)) return state;
      const normalized = normalizeEmbeddedSignupEvent(action.event);
      if (!normalized) return state;
      if (normalized.kind === "cancel") {
        return { phase: "error", error: { kind: "cancelled" } };
      }
      if (normalized.kind === "unsupported") {
        return { phase: "error", error: { kind: "unsupported_business_app" } };
      }
      if (normalized.kind === "error") {
        return {
          phase: "error",
          error: {
            kind: "meta_error",
            ...(normalized.message ? { detail: normalized.message } : {}),
          },
        };
      }
      if (!normalized.wabaId) {
        return {
          phase: "error",
          error: {
            kind: "meta_error",
            detail: "Data WABA atau nomor tidak diterima dari Meta.",
          },
        };
      }
      if (!normalized.phoneNumberId) {
        return { phase: "error", error: { kind: "missing_phone" } };
      }
      const session: EmbeddedSignupSession = {
        ...state.session,
        wabaId: normalized.wabaId,
        phoneNumberId: normalized.phoneNumberId,
      };
      if (session.code) return { phase: "processing", session };
      if (session.loginEmpty) {
        return { phase: "error", error: { kind: "missing_code" } };
      }
      return activeWithSession(state, session);
    }
    case "CONNECT_SUCCESS":
      if (state.phase !== "processing") return state;
      return { phase: "success", result: action.result };
    case "CONNECT_ERROR":
      if (state.phase !== "processing") return state;
      return { phase: "error", error: action.error };
  }
}

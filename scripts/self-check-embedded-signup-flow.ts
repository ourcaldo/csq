import assert from "assert";
import {
  classifyConnectError,
  embeddedSignupReducer,
  initialEmbeddedSignupState,
  type EmbeddedSignupState,
} from "../apps/dashboard/src/lib/embedded-signup-flow";
import {
  isFacebookMessageOrigin,
  parseEmbeddedSignupMessage,
  resizeFacebookPopupFeatures,
} from "../apps/dashboard/src/lib/facebook-sdk";
import { ApiError } from "../apps/dashboard/src/lib/api-client";
import { parseConnectChannelKey } from "../apps/dashboard/src/components/dashboard/channels/connect-flow-config";

// Embedded Signup flow reducer self-check. No browser or Meta credentials.
//   npx tsx scripts/self-check-embedded-signup-flow.ts

const finishEvent = {
  type: "WA_EMBEDDED_SIGNUP" as const,
  event: "FINISH",
  data: { waba_id: "WABA_1", phone_number_id: "PHONE_1" },
};

const result = {
  channelId: "channel-1",
  provider: "CLOUD_API" as const,
  status: "CONNECTED",
  qr: null,
  code: null,
  label: "Saluran WhatsApp",
  phoneNumber: "628123",
  wabaId: "WABA_1",
  externalId: "PHONE_1",
  agentId: null,
};

function startWaiting(): EmbeddedSignupState {
  let state = embeddedSignupReducer(initialEmbeddedSignupState, { type: "START" });
  state = embeddedSignupReducer(state, { type: "POPUP_LAUNCHED" });
  return state;
}

// Dynamic channel payload parsing.
assert.strictEqual(parseConnectChannelKey("whatsapp"), "whatsapp");
assert.strictEqual(parseConnectChannelKey("whatsapp-pribadi"), "whatsapp-pribadi");
assert.strictEqual(parseConnectChannelKey(["whatsapp"]), "whatsapp");
assert.strictEqual(parseConnectChannelKey("threads"), null);
assert.strictEqual(parseConnectChannelKey(undefined), null);

// Origin and message parsing.
assert.strictEqual(isFacebookMessageOrigin("https://facebook.com"), true);
assert.strictEqual(isFacebookMessageOrigin("https://web.facebook.com"), true);
assert.strictEqual(isFacebookMessageOrigin("https://www.facebook.com"), true);
assert.strictEqual(isFacebookMessageOrigin("https://evilfacebook.com"), false);
assert.strictEqual(isFacebookMessageOrigin("https://facebook.com.evil.test"), false);
assert.strictEqual(isFacebookMessageOrigin("http://facebook.com"), false);
assert.strictEqual(
  resizeFacebookPopupFeatures(
    "width=600,height=679,left=59.5,top=15.6,scrollbars=1,toolbar=0",
    1920,
    1040
  ),
  "width=960,height=900,left=480,top=70,scrollbars=1,toolbar=0"
);
assert.strictEqual(
  resizeFacebookPopupFeatures(
    "width=600,height=679,left=59.5,top=15.6,scrollbars=1,toolbar=0",
    1366,
    728
  ),
  "width=960,height=688,left=203,top=20,scrollbars=1,toolbar=0"
);
assert.ok(parseEmbeddedSignupMessage(JSON.stringify(finishEvent)) !== null);
assert.ok(parseEmbeddedSignupMessage(finishEvent) !== null);
assert.strictEqual(parseEmbeddedSignupMessage("{not-json"), null);

// Session info before code, then code, proceeds once.
let state = startWaiting();
state = embeddedSignupReducer(state, { type: "META_EVENT", event: finishEvent });
assert.strictEqual(state.phase, "waiting_meta");
state = embeddedSignupReducer(state, { type: "CODE_RECEIVED", code: "CODE_1" });
assert.strictEqual(state.phase, "processing");

// Duplicate events after processing are ignored.
const processingState = state;
state = embeddedSignupReducer(state, { type: "META_EVENT", event: finishEvent });
assert.strictEqual(state, processingState);

// Code before session info also proceeds once.
state = startWaiting();
state = embeddedSignupReducer(state, { type: "CODE_RECEIVED", code: "CODE_1" });
assert.strictEqual(state.phase, "waiting_meta");
state = embeddedSignupReducer(state, { type: "META_EVENT", event: finishEvent });
assert.strictEqual(state.phase, "processing");
state = embeddedSignupReducer(state, { type: "CONNECT_SUCCESS", result });
assert.strictEqual(state.phase, "success");

// Closing the final Meta screen without Finish sends assets but no code.
state = startWaiting();
state = embeddedSignupReducer(state, { type: "META_EVENT", event: finishEvent });
state = embeddedSignupReducer(state, { type: "LOGIN_EMPTY" });
assert.strictEqual(state.phase, "error");
if (state.phase === "error") {
  assert.strictEqual(state.error.kind, "missing_code");
}

// Callback empty first, then FINISH event still resolves to missing_code.
state = startWaiting();
state = embeddedSignupReducer(state, { type: "LOGIN_EMPTY" });
assert.strictEqual(state.phase, "waiting_meta");
state = embeddedSignupReducer(state, { type: "META_EVENT", event: finishEvent });
assert.strictEqual(state.phase, "error");
if (state.phase === "error") {
  assert.strictEqual(state.error.kind, "missing_code");
}

// Callback empty with no Meta event times out to cancelled.
state = startWaiting();
state = embeddedSignupReducer(state, { type: "LOGIN_EMPTY" });
state = embeddedSignupReducer(state, { type: "LOGIN_EMPTY_TIMEOUT" });
assert.strictEqual(state.phase, "error");
if (state.phase === "error") {
  assert.strictEqual(state.error.kind, "cancelled");
}

// FINISH without phone number.
state = startWaiting();
state = embeddedSignupReducer(state, {
  type: "META_EVENT",
  event: {
    type: "WA_EMBEDDED_SIGNUP",
    event: "FINISH",
    data: { waba_id: "WABA_1" },
  },
});
assert.strictEqual(state.phase, "error");
if (state.phase === "error") {
  assert.strictEqual(state.error.kind, "missing_phone");
}

// CANCEL, ERROR, and unsupported finish flows are distinct errors.
state = startWaiting();
state = embeddedSignupReducer(state, {
  type: "META_EVENT",
  event: { type: "WA_EMBEDDED_SIGNUP", event: "CANCEL" },
});
assert.strictEqual(state.phase, "error");
if (state.phase === "error") {
  assert.strictEqual(state.error.kind, "cancelled");
}

state = startWaiting();
state = embeddedSignupReducer(state, {
  type: "META_EVENT",
  event: {
    type: "WA_EMBEDDED_SIGNUP",
    event: "ERROR",
    data: { error_message: "Meta error" },
  },
});
assert.strictEqual(state.phase, "error");
if (state.phase === "error") {
  assert.strictEqual(state.error.kind, "meta_error");
  assert.strictEqual(state.error.detail, "Meta error");
}

state = startWaiting();
state = embeddedSignupReducer(state, {
  type: "META_EVENT",
  event: {
    type: "WA_EMBEDDED_SIGNUP",
    event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
    data: { waba_id: "WABA_1", phone_number_id: "PHONE_1" },
  },
});
assert.strictEqual(state.phase, "error");
if (state.phase === "error") {
  assert.strictEqual(state.error.kind, "unsupported_business_app");
}

// Late events after error are ignored, retry starts a fresh attempt.
const errorState = state;
state = embeddedSignupReducer(state, { type: "CODE_RECEIVED", code: "LATE" });
assert.strictEqual(state, errorState);
state = embeddedSignupReducer(state, { type: "START" });
assert.strictEqual(state.phase, "opening_popup");
state = embeddedSignupReducer(state, { type: "POPUP_LAUNCHED" });
assert.strictEqual(state.phase, "waiting_meta");

// Connect error classification.
const tokenError = classifyConnectError(
  new ApiError("VALIDATION_ERROR", "expired", {
    stage: "token_exchange",
    retryable: false,
  })
);
assert.strictEqual(tokenError.kind, "code_expired");
const registerError = classifyConnectError(
  new ApiError("VALIDATION_ERROR", "register failed", {
    stage: "phone_register",
    retryable: true,
  })
);
assert.strictEqual(registerError.kind, "post_exchange_failed");
const limitError = classifyConnectError(
  new ApiError("PERMISSION_DENIED", "Paket hanya mendukung 1 saluran aktif.")
);
assert.strictEqual(limitError.kind, "server_error");

console.log("embedded-signup flow self-check passed");

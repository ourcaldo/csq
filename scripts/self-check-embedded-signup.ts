import assert from "assert";
import {
  EmbeddedSignupError,
  onboardEmbeddedSignup,
} from "@attcos/core/services/whatsapp";

// Embedded Signup self-check: code exchange, WABA phone check, webhook
// subscribe, phone register. Stubbed fetch - no Meta credentials needed.
//   npx tsx scripts/self-check-embedded-signup.ts

type Call = { url: string; method: string; body: string | null };
type FailKey = "token" | "phones" | "subscribe" | "register";
const calls: Call[] = [];
const originalFetch = globalThis.fetch;
let failAt: FailKey | null = null;
let failStatus = 400;
let failuresRemaining = 1;

function shouldFail(key: FailKey): boolean {
  if (failAt !== key || failuresRemaining <= 0) return false;
  failuresRemaining -= 1;
  return true;
}

function resetFailure(key: FailKey | null, status = 400, count = 1) {
  failAt = key;
  failStatus = status;
  failuresRemaining = count;
}

globalThis.fetch = async (input, init) => {
  const url =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = init?.method ?? "GET";
  calls.push({
    url,
    method,
    body: typeof init?.body === "string" ? init.body : null,
  });
  const fail = (message: string) =>
    new Response(JSON.stringify({ error: { message } }), {
      status: failStatus,
      headers: { "content-type": "application/json" },
    });
  if (url.includes("/oauth/access_token")) {
    if (shouldFail("token")) return fail("bad code");
    return new Response(JSON.stringify({ access_token: "biz-token", token_type: "bearer" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (url.includes("/WABA_1/phone_numbers")) {
    if (shouldFail("phones")) return fail("no waba");
    return new Response(
      JSON.stringify({ data: [{ id: "PHONE_1", display_phone_number: "628123" }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  if (url.includes("/WABA_1/subscribed_apps")) {
    if (shouldFail("subscribe")) return fail("subscribe failed");
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (url.includes("/PHONE_1/register")) {
    if (shouldFail("register")) return fail("bad pin");
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  throw new Error(`unexpected fetch ${url}`);
};

const input = {
  appId: "APP_1",
  appSecret: "SECRET_1",
  code: "CODE_1",
  wabaId: "WABA_1",
  phoneNumberId: "PHONE_1",
  pin: "123456",
};

try {
  const result = await onboardEmbeddedSignup(input);
  assert.strictEqual(result.token, "biz-token");
  assert.strictEqual(result.displayNumber, "628123");
  assert.strictEqual(result.wabaId, "WABA_1");
  assert.strictEqual(result.phoneNumberId, "PHONE_1");
  assert.strictEqual(calls.length, 4, "four Graph calls expected");
  assert.ok(calls[0].url.includes("client_id=APP_1"), "app id in token exchange");
  assert.ok(calls[0].url.includes("code=CODE_1"), "code in token exchange");
  assert.strictEqual(calls[1].method, "GET", "phone lookup is GET");
  assert.strictEqual(calls[2].method, "POST", "subscribe is POST");
  assert.strictEqual(calls[3].method, "POST", "register is POST");
  const regBody = JSON.parse(calls[3].body ?? "{}");
  assert.deepStrictEqual(regBody, { messaging_product: "whatsapp", pin: "123456" });

  calls.length = 0;
  const generated = await onboardEmbeddedSignup({ ...input, pin: undefined });
  assert.match(generated.pin, /^\d{6}$/, "generated pin is 6 digits");
  const generatedBody = JSON.parse(calls[3].body ?? "{}");
  assert.deepStrictEqual(generatedBody, {
    messaging_product: "whatsapp",
    pin: generated.pin,
  });

  calls.length = 0;
  resetFailure("register", 400, 1);
  await assert.rejects(
    () => onboardEmbeddedSignup(input),
    (err: unknown) =>
      err instanceof EmbeddedSignupError &&
      err.stage === "phone_register" &&
      err.retryable === false &&
      /Registrasi nomor Meta gagal/.test(err.message)
  );

  calls.length = 0;
  resetFailure("register", 500, 2);
  const retried = await onboardEmbeddedSignup(input);
  assert.strictEqual(retried.phoneNumberId, "PHONE_1");
  assert.strictEqual(
    calls.filter((call) => call.url.includes("/PHONE_1/register")).length,
    3,
    "transient register failures retry twice then succeed"
  );

  calls.length = 0;
  resetFailure("subscribe", 500, 3);
  await assert.rejects(
    () => onboardEmbeddedSignup(input),
    (err: unknown) =>
      err instanceof EmbeddedSignupError &&
      err.stage === "webhook_subscribe" &&
      err.retryable === true &&
      /Gagal berlangganan webhook Meta/.test(err.message)
  );
  assert.strictEqual(
    calls.filter((call) => call.url.includes("/WABA_1/subscribed_apps")).length,
    3,
    "exhausted retry returns after three attempts"
  );

  calls.length = 0;
  resetFailure("token", 500, 1);
  await assert.rejects(
    () => onboardEmbeddedSignup(input),
    (err: unknown) =>
      err instanceof EmbeddedSignupError &&
      err.stage === "token_exchange" &&
      err.retryable === false &&
      /Penukaran kode Embedded Signup gagal/.test(err.message)
  );
  assert.strictEqual(
    calls.filter((call) => call.url.includes("/oauth/access_token")).length,
    1,
    "token exchange is never retried"
  );

  calls.length = 0;
  resetFailure(null);
  await assert.rejects(
    () => onboardEmbeddedSignup({ ...input, phoneNumberId: "OTHER_PHONE" }),
    (err: unknown) =>
      err instanceof EmbeddedSignupError &&
      err.stage === "phone_lookup" &&
      /Nomor WhatsApp tidak ditemukan di WABA hasil Embedded Signup/.test(err.message)
  );

  console.log("embedded-signup self-check passed");
} finally {
  globalThis.fetch = originalFetch;
}

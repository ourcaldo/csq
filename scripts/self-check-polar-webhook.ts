// Self-check for the Polar webhook signature verification (PRD 35): signs a
// payload with a known secret in both the modern (whsec_) and legacy forms and
// asserts verifyPolarWebhook accepts a valid signature and rejects tampering,
// missing headers, and the wrong secret.
import { createHmac } from "crypto";
import { polarSubscriptionEventSchema, verifyPolarWebhook } from "../packages/core/src/lib/polar";

process.env.POLAR_WEBHOOK_SECRET = "whsec_" + Buffer.from("test-secret-bytes-0123456789").toString("base64");

const id = "evt_test_123";
const timestamp = String(Math.floor(Date.now() / 1000));
const body = JSON.stringify({ type: "subscription.active", data: { id: "sub_1", status: "active", product: { id: "p1" } } });

function sig(key: string): string {
  return "v1," + createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
}

const modernKey = Buffer.from("test-secret-bytes-0123456789");
const headers = (signature: string) => ({
  "webhook-id": id,
  "webhook-timestamp": timestamp,
  "webhook-signature": signature,
});

const checks = {
  modernValid: verifyPolarWebhook(body, headers(sig(modernKey))),
  legacyValid: ((): boolean => {
    const legacyKey = Buffer.from(Buffer.from(process.env.POLAR_WEBHOOK_SECRET ?? "", "utf8").toString("base64"), "utf8");
    return verifyPolarWebhook(body, headers(sig(legacyKey)));
  })(),
  tamperedBodyRejected: !verifyPolarWebhook(body + " ", headers(sig(modernKey))),
  badSignatureRejected: !verifyPolarWebhook(body, headers("v1,AAAAAAAAAAAAAAAAAAAAAA==")),
  missingHeadersRejected: !verifyPolarWebhook(body, {}),
  wrongSecretRejected: ((): boolean => {
    const saved = process.env.POLAR_WEBHOOK_SECRET;
    process.env.POLAR_WEBHOOK_SECRET = "whsec_" + Buffer.from("different-secret").toString("base64");
    const ok = !verifyPolarWebhook(body, headers(sig(modernKey)));
    process.env.POLAR_WEBHOOK_SECRET = saved;
    return ok;
  })(),
  // checkout.* payloads share the id/status/product shape; they must NOT parse
  // (regression: an opened checkout once activated the plan).
  checkoutEventRejected: !polarSubscriptionEventSchema.safeParse(
    JSON.parse(JSON.stringify({ type: "checkout.created", data: { id: "co_1", status: "open", product: { id: "p1" } } }))
  ).success,
  subscriptionEventAccepted: polarSubscriptionEventSchema.safeParse(JSON.parse(body)).success,
};

const failed = Object.entries(checks).filter(([, ok]) => !ok);
console.log(JSON.stringify({ checks, passed: Object.keys(checks).length - failed.length }));
process.exit(failed.length === 0 ? 0 : 1);

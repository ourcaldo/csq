// ATTCos brand constants for the marketing site (apps/web). Single source
// for the web app; the dashboard, admin and shared UI defaults now also use
// the ATTCos brand (full migration 2026-12-21).
export const BRAND_NAME = "ATTCos";
export const BRAND_POSITIONING = "Assist. Think. Transform.";
export const BRAND_TAGLINE = "AI-Powered Customer Operations System";
export const BRAND_DESCRIPTION =
  "ATTCos - AI-Powered Customer Operations System untuk UMKM Indonesia. ATTCos membantu melayani pelanggan di WhatsApp: memahami data bisnis Anda, menjawab 24/7, dan menindak dengan izin Anda.";

// Legal pages (ToS, privacy, refund, contact) name the operator entity and the
// single support address; keep them here so a rename touches one file.
export const OPERATOR_NAME = "PT Attcos Teknologi Indonesia";
export const SUPPORT_EMAIL = "support@attcos.com";

// Where the product app (register/login/dashboard) lives. apps/web is a
// separate deploy with no auth routes, so every conversion CTA must leave
// for the app origin; override with NEXT_PUBLIC_APP_URL when the app gets
// its own domain. Self-hosted single-origin deploys set it to their domain.
export const APP_URL = (
  process.env.NEXT_PUBLIC_APP_URL ?? "https://csq-dashboard.onrender.com"
).replace(/\/$/, "");

// The product API serving the public plan catalog (GET /api/v1/public/plans).
// Used server-side only (getStaticProps); override for self-hosted installs.
export const PLANS_API_URL = (
  process.env.PLANS_API_URL ?? "https://csq-api.onrender.com"
).replace(/\/$/, "");

// Public origin of the landing site (apps/web), single source for
// robots.txt and sitemap.xml. NEXT_PUBLIC_SITE_URL wins in every
// deployment; the fallback below is the brand's production origin so the
// generated files stay absolute (and spec-valid) even when the env var is
// missing (audit 2026-11-29 L28).
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://attcos.com"
).replace(/\/$/, "");

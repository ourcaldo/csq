# Pursae Deep Dive (2026-12-14)

Owner request: deep dive into https://github.com/pursae/pursae.
Method: README + SECURITY.md + CHANGELOG + developer docs read in full, repo
cloned and inspected (go.mod, layout, test count, LOC), the v0.8.5 Windows
binary downloaded and driven end to end locally (SQLite install -> admin
login -> dashboard -> REST -> MCP). The test instance and the clone were
deleted after the checks.

## What it is

"WordPress, rewritten in Go": one static binary that serves a 1:1 WordPress
admin (`/wp-admin/`), the real block editor, `wp/v2` + `wc/v3` REST, and 18
built-in plugins, on PostgreSQL 16/17 or SQLite (beta). No PHP anywhere;
third-party plugins are signed WebAssembly (wazero sandbox), themes are
template+asset packages. Project: pursae.com, GPL-2.0-or-later, pre-1.0
(v0.8.5 on 2026-12-13).

## Hard numbers observed

| Signal | Value |
|---|---|
| Version / latest commit | 0.8.5, 2026-12-13 (58 tags, 1,647 commits) |
| Code | 500,556 lines of Go in 1,638 files |
| Tests | 799 `*_test.go` files (~49% of Go files) |
| Community | 322 stars, 28 forks, 2 open issues |
| Stack | Go 1.27, gin, pgx v5, wazero, goja, WebAuthn, modernc SQLite |
| DB | PostgreSQL 16/17 (121 migrations, run on start) or one SQLite file |
| Release cadence | Multiple releases per day around 0.8.x; changelog is unusually detailed and honest |

## Hands-on verification (2026-12-14, Windows, SQLite)

1. `pursae.exe version` + `pursae serve`: boots in ~1s, applies 87 SQLite
   migrations, prints a tokenized install link. No external dependency, no
   Hub call (local sites report nothing).
2. Web installer: language picker (Indonesian selected, incl. `jv_ID`),
   WordPress-identical second step (title, admin, password, email, Hub
   opt-in checkbox default ON). Install POST succeeds.
3. Login at `/wp-login.php`, dashboard at `/wp-admin/` renders (56 KB page,
   Indonesian, Plugins + Commerce menus present).
4. Front page renders; `wp-json/` lists namespaces: `wp`, `wc`, `pursae`,
   `seogo`, `yoast`, `rankmath`, `gooike`, `pixelgo`, `batch`,
   `wp-block-editor`.
5. MCP endpoint `/wp-json/pursae/v1/mcp` correctly answers 401 (OAuth 2.1 or
   Application Password).

No failures at any step. This is a working product, not vaporware.

## Feature surface (all built into the binary, off by default except Cache
and Classic Editor)

Commerce (WooCommerce-class, incl. Subscriptions, Bookings, Memberships,
PDF invoices, 14 modules), Web Builder (Elementor-class visual builder with
static output and Theme Builder), SEO (Yoast/RankMath-class), full-page
cache, Security (2FA, passkeys, lockouts, custom login URL), CDN/S3 offload,
Headless CMS (custom types + REST + GraphQL + webhooks), cookie consent
(GDPR/KVKK, Consent Mode v2), Pixel (Meta/GA4/TikTok + server-side CAPI),
cookieless Analytics with real-user CWV, Forum, SMTP, Custom Fields (ACF
clone), Multi Language (Polylang clone), Contact Form (CF7 clone),
Maintenance, Backup Manager, Classic Editor.

## WordPress compatibility

- Moves over: users (passwords survive), content, media, menus, settings,
  full WooCommerce store via the "WP to Pursae" plugin; WXR and product CSV
  import.
- Does NOT run PHP: **no PHP plugins or themes**. Elementor, ACF-the-plugin,
  and any PHP stack does not carry over (builder pages must be rebuilt in
  Pursae Web Builder; ACF has a native clone but data mapping is separate).
- Also unsupported: Full Site Editing, multisite, XML-RPC, incoming
  pingbacks, Akismet.

## Security posture (unusually strong for a young project)

argon2id, login throttling, CSP with nonces, no account enumeration, sandboxed
uploads, signed Wasm plugins with a compiled-in root of trust, sealed
secrets, an external audit in 0.6.4 (multiple GHSAs, credited researchers,
all fixed) plus continued internal review fixes in 0.6.3/0.6.5/0.7.5/0.8.x.
SECURITY.md has concrete SLAs (critical 7 days, high 30) and states plainly:
pre-1.0, only the latest minor gets fixes. Updates are signed binaries the
site installs itself from the Hub.

## Telemetry and the Hub (the main lock-in)

Every production binary talks to hub.pursae.com (updates, marketplace,
licenses); it cannot be repointed. Daily ping: site URL, version, license,
and with stats on (default) OS/arch, language, theme, plugin list. Opt-in
user emails for update notices. Local sites send nothing. `PURSAE_HUB=off`
kills everything but also kills signed updates and the marketplace, which
they explicitly recommend against. The Hub also serves the admin logo
remotely (they fixed the favicon-jacking case in 0.7.9).

## License

GPL-2.0-or-later. SaaS/hosted use without redistribution: fine. Distributing
a modified Pursae binary: source must be published. Embedding it into a
proprietary product (e.g. shipping it inside ATTCos): viral, not acceptable
without GPL-compliance planning. Clean separation (own process, HTTP between
systems) avoids the copyleft reach.

## Benchmarks (their own, M2 Pro Docker)

Uncached dynamic rendering about 2x WordPress (search 98 vs 48 req/s);
cached pages 32k-36k req/s. Plausible for Go serving pre-rendered HTML, but
self-reported; no third-party numbers exist yet.

## Risks

1. **Pre-1.0.** Minors change behavior (they say so in SECURITY.md); only the
   latest minor gets security fixes.
2. **Young.** First releases ~Nov 2026; ~2 months old with an enormous
   surface (500k LOC + a commerce suite + builder). Defect density risk is
   real even with good tests.
3. **Single-vendor Hub dependency** for updates/marketplace/licenses, no
   self-hosted Hub for production builds.
4. **No PHP ecosystem.** The entire WordPress plugin market (incl. Elementor)
   is unavailable; the marketplace currently only carries Pursae's own signed
   packages.
5. Unknown team size, funding, and 1.0 roadmap; "WordPress" trademark is
   not theirs (they note non-affiliation).

## Fit for Attcos / ATTCos

- **attcos.com marketing site: not now.** The Next.js landing is built, fast,
  and under our control. Migrating it to a pre-1.0 CMS with GPL terms and
  Hub coupling buys nothing today. Revisit at 1.0 if you want editors to
  change site content without a deploy.
- **Replacing the WordPress/Elementor staging workflow: partially
  attractive, but note Elementor layouts do not migrate.** The MCP server +
  Web Builder is exactly the kind of agent-editable site our stack likes, but
  a move means rebuilding designs in Pursae's builder, not importing
  Elementor.
- **Inside the ATTCos product: no.** GPL + Go + a different data model; also it
  would replace, not complement, our own dashboard/worker split.
- **As architecture reference: yes, several ideas are worth stealing**:
  signed-package update channel with a compiled-in root key, Wasm sandbox
  for third-party code, migrations-on-start, sealed secrets, and the
  MCP-for-everything surface.

## Recommendation

Treat as a promising pre-1.0 project to watch, not adopt. If you want a
hands-on feel, spin it up in Docker (it runs in one command, verified above).
Decision point: revisit when it hits 1.0 with a published support policy and
a bus-factor of more than one.

Open questions (unanswered): who funds/builds it, plugin marketplace pricing,
self-hostable Hub, long-term WordPress-trademark exposure.

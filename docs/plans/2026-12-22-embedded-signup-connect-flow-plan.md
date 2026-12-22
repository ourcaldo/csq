# Embedded Signup Connect Flow Enhancement Plan (2026-12-22)

Status: EXECUTED 2026-12-22 (owner approved plan and said continue). See
Execution notes at the bottom.

Owner request:
- During the connection flow, the main window must switch to a dedicated flow screen and must not allow clicking around, going back, closing the modal, or dismissing it by accident while the Meta popup is active.
- Follow the Cekat-style sequence: choose channel, show an instruction screen, open the Meta popup, show an error when the popup is closed unfinished, show progress after the popup finishes, and show a clear success state.
- Remove the current marketing-style copy. The connect screen must be an instruction page whose content is selected by a channel payload such as `channel=whatsapp`, not hardcoded copy for one provider.
- Fix the case where the popup flow completes but ATTCos shows a static view or needs another retry before succeeding.

## 1. Current behavior and root causes

Verified in:
- `apps/dashboard/src/pages/dashboard/saluran/index.tsx`
- `apps/dashboard/src/lib/facebook-sdk.ts`
- `apps/dashboard/src/pages/api/dashboard/channels/connect.ts`
- `packages/core/src/services/whatsapp.ts`

### 1.1 Modal is not locked during the flow

- `Modal` closes on backdrop click.
- The global Escape handler calls `setModal(null)` regardless of the active step or in-flight request.
- `ModalHeader` always renders an enabled X close button.
- Step 2 always renders the `Kembali` button, the manual fallback link, and the Meta CTA while `esLoading` or `connecting` is true.
- Closing the modal removes the `postMessage` listener because it only runs while `modal === "add" && addStep === 2`. Late Meta events are then lost.

### 1.2 The Meta completion signals are treated as one all-or-nothing event

Current state uses separate `esCode` and `esInfo` values and only submits when both exist:
- `esCode` comes from the `FB.login` callback.
- `esInfo` (`wabaId`, `phoneNumberId`) comes from a `postMessage` `WA_EMBEDDED_SIGNUP` event.
- `finishEmbeddedSignup` runs only when both are present. There is no timeout, no intermediate waiting state, and no recovery if only one signal arrives.
- If the Meta popup closes on the final screen without clicking Finish, Meta sends the session info but does not send the exchangeable code. The current `FB.login` callback treats the missing code as "Login Facebook dibatalkan atau tidak selesai", even though the session info may already have arrived. Official Meta documentation confirms this behavior: closing the popup on the final screen counts as successful onboarding for session info, while the exchangeable code is returned only when the user clicks Finish. Reference: `https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation`.
- The `postMessage` handler only accepts `event === "FINISH"` with both `waba_id` and `phone_number_id`. Any other `FINISH*` event is collapsed into the unsupported WhatsApp Business app error.
- The origin check uses `event.origin.endsWith("facebook.com")`, which accepts attacker-controlled domains ending in `facebook.com`. It should allow only exact official Meta origins.
- The listener is only mounted for step 2. If the event arrives during another step or after a retry transition, it is dropped.

### 1.3 Error, processing, and success states are unclear

- Step 2 keeps showing the same static provider panel while the request is running.
- Backend errors render as a banner at the top of the old step 2 view. There is no retry action, no stage explanation, and no clear success screen.
- Step 4 is a form, not a dedicated success state. If the post-connect PATCH fails or the user closes during the request, the channel may already exist with the default label but the user sees no clear confirmation.
- `finishEmbeddedSignup` creates the channel with label `"Saluran WhatsApp"` and does not send the selected agent. The user then has to complete a second form in step 4.

### 1.4 Backend onboarding is not retry-aware

`POST /api/dashboard/channels/connect` performs all Meta steps in one request:
1. Exchange the one-time code for a business token.
2. Look up the phone number in the WABA.
3. Subscribe the app to WABA webhooks.
4. Register the phone number with an auto-generated 6-digit PIN.
5. Create or update the channel row.

Issues:
- The exchangeable code is time-limited and one-time. If a later Meta step fails, the code has already been consumed and the user must restart Embedded Signup.
- Transient Meta failures on steps 2 to 4 are not retried server-side, even though those calls can be retried with the token that was already obtained.
- If the channel was created but the response was lost, a client retry can hit the duplicate check and show "Nomor WhatsApp ini sudah terdaftar di workspace lain" instead of returning the already-connected channel.
- Errors are plain strings. The UI cannot distinguish expired code, popup cancellation, unsupported flow, phone lookup failure, webhook failure, registration failure, or channel limit failure.
- Existing self-check `scripts/self-check-embedded-signup.ts` covers the service calls but not the browser flow state or event ordering.

## 2. Target flow

Keep the add flow as a popup/modal on `/dashboard/saluran`. Do not turn it into a single full-page setup route; the owner already requires popup behavior. The modal content changes by state, and the instruction content is selected from a channel payload.

Recommended payload shape:
- `channel: "whatsapp"` for the current flow.
- A small config registry keyed by channel key supplies title, steps, CTA label, icon, flow kind, and manual fallback.
- The modal state carries the payload; no provider-specific copy is hardcoded inside the JSX.
- Future channels add a registry entry instead of adding branches throughout the page. Only WhatsApp is implemented now.

### 2.1 Flow state machine

Replace the ad hoc Embedded Signup booleans with one explicit state:

1. `select_method`: existing choice between WhatsApp Business API and Tautkan Nomor.
2. `instruction`: dynamic instruction screen for `channel=whatsapp`.
3. `opening_popup`: short transitional state while loading the Facebook SDK and calling `FB.login`.
4. `waiting_meta`: Meta popup is open; modal is locked and shows waiting content.
5. `processing`: both code and asset IDs received; `POST /api/dashboard/channels/connect` is in flight.
6. `success`: channel connected; show summary and next actions.
7. `error`: recoverable failure with a specific title, explanation, and action buttons.

Rules:
- The `postMessage` listener and `FB.login` callback state live for the whole Embedded Signup attempt, not only one render step.
- Store `code`, `wabaId`, `phoneNumberId`, and Meta event separately. Process when both required parts exist, regardless of arrival order.
- Ignore duplicate or late events from an older attempt. Reset all attempt state when the user retries or cancels.
- Never call the backend until `code`, `wabaId`, and `phoneNumberId` are all present.

### 2.2 Modal lock and cancellation behavior

While `opening_popup`, `waiting_meta`, or `processing`:
- Backdrop click does nothing.
- Escape does nothing.
- Header X is hidden or disabled.
- `Kembali` is hidden or disabled.
- Manual credential fields, provider cards, and links are not interactive.
- Underlying page is covered by the existing modal overlay.

Cancellation:
- Provide an explicit secondary `Batalkan` action in `waiting_meta` only. Clicking it switches the modal content to a confirmation state inside the same modal: "Batalkan proses koneksi?" with `Lanjut Menunggu` and `Ya, Batalkan`.
- Confirming cancel resets the attempt, closes the modal, and leaves no channel row behind. The Meta popup cannot be force-closed reliably from another origin, so late events from it are ignored.
- During `processing`, do not allow cancel; wait for the backend response. This prevents closing while the channel may be created.
- In `success` and `error`, closing is allowed normally.
- Add a browser `beforeunload` warning while an attempt is waiting or processing.

### 2.3 Meta event handling matrix

Use strict HTTPS origin validation:
- Hostname must be `facebook.com` or end with `.facebook.com` (covers `facebook.com`, `www.facebook.com`, `web.facebook.com`).
- Reject lookalikes such as `evilfacebook.com` and non-HTTPS origins.

Validate the payload with Zod. Accept the documented session info event shape. Handle these outcomes explicitly:

| Outcome | UI state | Action |
|---|---|---|
| `FINISH` with `waba_id`, `phone_number_id`, and code received | `processing` | Call connect API |
| `FINISH` with IDs but no code (popup closed on final screen without Finish) | `error` | Explain that Finish must be clicked; offer `Ulangi Pendaftaran` |
| `FINISH` with `waba_id` but no `phone_number_id` | `error` | Explain that no number was selected; offer `Ulangi Pendaftaran` |
| `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` or other unsupported finish flow | `error` | Explain that WhatsApp Business app numbers are not supported; offer `Atur Manual` and `Tutup` |
| `CANCEL` | `error` | Explain that registration was cancelled; offer `Coba Lagi` and `Tutup` |
| `ERROR` | `error` | Show a safe Meta error message or fallback; offer `Coba Lagi` |
| `FB.login` returns no code and no session info | `error` | Explain that the Meta window was closed unfinished; offer `Coba Lagi` |
| Popup blocked or SDK failed to load | `error` | Explain how to allow popups; offer `Coba Lagi` |
| Only code received, or only IDs received | stay in `waiting_meta` | After 90 seconds show a non-blocking help hint with cancel/retry guidance; do not auto-fail |

### 2.4 Instruction screen and copy

Remove the current copy:
- "Hubungkan WhatsApp Business API"
- "Sambungkan nomor resmi lewat Facebook Embedded Signup"
- "Hubungkan via Facebook (Embedded Signup)"
- "Pilih atau buat WABA dan nomor WhatsApp langsung di jendela Meta. Token, WABA ID, dan webhook diisi otomatis."
- "Sambungkan dengan Facebook"
- "Jendela Meta akan terbuka. Selesaikan pendaftaran sampai tombol Continue/Finish, lalu kembali ke halaman ini."

Replace with an instruction screen driven by `channel=whatsapp`:

Title:
"Hubungkan WhatsApp"

Intro:
"Ikuti langkah berikut untuk menghubungkan nomor WhatsApp Business Anda."

Steps:
1. "Siapkan nomor WhatsApp Business dan akses ke akun Meta Business Anda."
2. "Klik tombol di bawah. Jendela Meta akan terbuka di jendela terpisah."
3. "Pilih atau buat akun WhatsApp Business, lalu selesaikan pendaftaran sampai menekan Finish."
4. "Kembali ke halaman ini. ATTCos akan menyelesaikan koneksi secara otomatis."

Primary CTA:
"Hubungkan WhatsApp"

Secondary link: removed 2026-12-22 (owner decision: manual credential flow is not used; Embedded Signup is the only Cloud API flow).

The screen uses ATTCos brand green for primary action and active accents, slate for text and borders. No blue CTA.

### 2.5 Waiting and processing screens

`waiting_meta`:
- Title: "Menunggu pendaftaran di jendela Meta"
- Body: "Selesaikan pendaftaran di jendela Meta. Jangan tutup jendela sebelum menekan Finish."
- Optional step list showing that the Meta window is open and the user needs to finish there. Do not fake step progress.
- Explicit `Batalkan` secondary action with the confirmation state described above.
- After 90 seconds, helper text: "Jika jendela Meta sudah tertutup, batalkan lalu coba lagi."

`processing`:
- Title: "Menghubungkan saluran..."
- Body: "Mohon tunggu, jangan tutup jendela ini."
- Indeterminate progress indicator. Do not fake per-stage progress unless the backend returns real stage updates.
- No cancel, close, or back controls.

### 2.6 Success screen

Replace the current step 4 form with a dedicated success state:
- Green check icon.
- Title: "WhatsApp berhasil terhubung"
- Body: "Nomor {phoneNumber} sudah terhubung ke ATTCos dan siap menerima pesan." Use the real display number returned by the connect API. If no number is returned, show the channel label.
- Summary rows: nama saluran, nomor, provider `WhatsApp Business API`.
- Primary button: `Atur Saluran` opens the existing Pengaturan Saluran modal for the new channel.
- Secondary button: `Selesai` closes the modal.
- Refresh the channel list in the background. If the list refresh fails, keep the success screen visible with the created channel summary.

Reuse the existing setup modal for label and agent editing instead of duplicating a second form on the success screen.

### 2.7 Error screen and retry behavior

Every error uses one consistent layout: icon, title, explanation, primary action, secondary action. No nested cards. Closing is allowed in error state.

Copy proposals:

| Case | Title | Body | Primary | Secondary |
|---|---|---|---|---|
| Cancelled or popup closed before completion | "Pendaftaran dibatalkan" | "Jendela Meta ditutup sebelum pendaftaran selesai. Tidak ada perubahan yang disimpan." | "Coba Lagi" | "Tutup" |
| Final screen closed without Finish | "Pendaftaran belum selesai" | "Jendela Meta ditutup sebelum tombol Finish ditekan. Buka lagi pendaftaran dan tekan Finish agar akses dapat diteruskan ke ATTCos." | "Ulangi Pendaftaran" | "Tutup" |
| No phone number selected | "Nomor WhatsApp belum dipilih" | "Pendaftaran selesai tanpa nomor WhatsApp. Buka lagi dan pilih atau tambahkan nomor WhatsApp." | "Ulangi Pendaftaran" | "Tutup" |
| Unsupported WhatsApp Business app number | "Nomor belum dapat dihubungkan" | "Nomor yang terdaftar di aplikasi WhatsApp Business belum didukung. Gunakan nomor WhatsApp Business API." | "Ulangi Pendaftaran" | "Tutup" |
| Meta ERROR event | "Pendaftaran gagal" | Safe Meta message or "Meta menolak pendaftaran. Periksa data lalu coba lagi." | "Coba Lagi" | "Tutup" |
| Popup blocked or SDK load failed | "Jendela Meta tidak dapat dibuka" | "Izinkan popup untuk situs ini, lalu coba lagi." | "Coba Lagi" | "Tutup" |
| Code expired or token exchange failed | "Kode pendaftaran kedaluwarsa" | "Kode dari Meta sudah tidak berlaku. Ulangi pendaftaran untuk mendapatkan kode baru." | "Ulangi Pendaftaran" | "Tutup" |
| Post-exchange Meta or server failure | "Koneksi belum selesai" | "Akun Meta sudah terhubung, tetapi ATTCos gagal menyelesaikan pendaftaran nomor. Coba lagi." | "Coba Lagi" | "Tutup" |
| Plan channel limit or permission | Server message, kept specific | Existing server message | "Tutup" | none |

Retry behavior:
- `Coba Lagi` / `Ulangi Pendaftaran` resets attempt state and returns to the instruction or opens the Meta popup again according to the error type. It must never reuse a consumed code.
- Manual fallback was removed 2026-12-22; there is no manual credential add path.
- Channel is not created on failed onboarding, so retry does not create duplicate rows.

## 3. Backend and API changes

Keep the all-or-nothing channel creation rule: do not create a channel row until Meta onboarding succeeds. Add the following reliability changes to `POST /api/dashboard/channels/connect` and `onboardEmbeddedSignup`:

### 3.1 Stage-aware errors

Return a safe, user-facing message plus an optional stage identifier so the UI can choose the right error screen:
- `token_exchange`
- `phone_lookup`
- `webhook_subscribe`
- `phone_register`
- `channel_save`
- `channel_limit` or existing permission errors

Do not expose tokens, app secrets, or raw Graph response bodies beyond the existing sanitized user message. Add server-side logging with tenant, channel or attempt context, stage, and Meta status.

Keep the API envelope compatible. Either add optional error details to the existing response or use a route-specific response shape; choose one in implementation and document it in PRD 15. All external inputs remain Zod-validated.

### 3.2 Retry transient Meta failures server-side

- Do not automatically retry the token exchange: the code is one-time and may already be consumed if the response was lost.
- After the token is obtained, retry transient failures on phone lookup, webhook subscribe, and phone register with a small bounded retry count and short backoff. These calls use the already-issued token and are safe to retry with the same PIN.
- Never retry 4xx validation or permission errors.
- If retries are exhausted, return the stage-aware error so the UI shows the post-exchange error state.

### 3.3 Idempotent success and duplicate handling

Before rejecting a duplicate `externalId`:
- If an existing channel in the same tenant has the same `provider=CLOUD_API` and `externalId` and is already connected through Embedded Signup, return success with that channel's summary instead of creating another row. This covers a lost response followed by a client retry.
- If the number belongs to another tenant, keep rejecting it with a clear message: "Nomor WhatsApp ini sudah terhubung ke workspace lain."
- If the number already exists in the same tenant but is archived or disconnected, return a specific message instead of claiming it belongs to another workspace. Do not silently overwrite an existing channel in this plan.

### 3.4 Connect response summary

Extend `ConnectResult` with the safe fields needed by the success screen:
- `channelId`
- `provider`
- `status`
- `label`
- `phoneNumber`
- `wabaId`

Never return tokens, app secrets, or registration PIN.

### 3.5 Not recommended now

Do not add a resumable onboarding draft table or a new `ONBOARDING` channel status in this iteration. That adds schema and list-visibility complexity. The combination of bounded server-side retries after token exchange, idempotent success on retry, and a clear restart flow covers the reported failures. Revisit a resumable draft only if production telemetry shows repeated post-exchange failures after retries.

## 4. Files expected to change when approved

- `apps/dashboard/src/pages/dashboard/saluran/index.tsx`: wire the new flow component and modal locking; keep existing list, manual, and Baileys flows working.
- New `apps/dashboard/src/components/dashboard/channels/embedded-signup-flow.tsx`: flow view, waiting, processing, success, and error states.
- New `apps/dashboard/src/components/dashboard/channels/connect-flow-config.ts`: payload-driven channel instruction config, starting with `whatsapp`.
- `apps/dashboard/src/lib/facebook-sdk.ts`: strict origin handling, event schema and event normalization helpers.
- `apps/dashboard/src/pages/api/dashboard/channels/connect.ts`: stage-aware errors, idempotent success, response summary.
- `packages/core/src/services/whatsapp.ts`: bounded retries for post-exchange Meta calls and structured errors.
- `packages/core/src/types/whatsapp.ts`: types for Embedded Signup error stages or result summary if shared.
- `scripts/self-check-embedded-signup.ts`: extend service checks for retry, stage errors, and idempotent retry.
- New flow state self-check script if the state machine is extracted into a pure helper.
- `docs/prd/15-multi-channel.md`: dated amendment after implementation describing the flow and API contract.
- `docs/plans/2026-12-22-embedded-signup-connect-flow-plan.md`: this plan, updated with execution status.

No changes to production monolith, `main`, or the production database branch. Work stays on `monorepo`.

## 5. Verification plan

### 5.1 Automated checks

- `npx tsc --noEmit -p apps/dashboard`
- `npm run lint -w apps/dashboard`
- `npm run check:encoding`
- Extend `scripts/self-check-embedded-signup.ts` for:
  - transient failure retried then success
  - exhausted retry returns stage-aware error
  - token exchange failure is not retried
  - same-tenant existing connected channel returns success without duplicate
  - other-tenant duplicate rejected with correct message
  - failure leaves no channel row
- Pure flow self-check for event ordering and state transitions:
  - code before session info and session info before code both proceed once
  - duplicate FINISH events do not double-submit
  - FINISH without code shows specific error, not success or cancel
  - FINISH with missing phone number shows specific error
  - CANCEL and ERROR show error states
  - unsupported finish event shows manual fallback
  - late events after cancel or retry are ignored
  - strict origin allowlist rejects `evilfacebook.com`
  - modal lock blocks close, back, Escape, and backdrop in waiting/processing states

### 5.2 Browser verification

Use local dashboard dev server against the clone database and a test Meta app/popup:
- Choose WhatsApp Business API and confirm dynamic instruction copy renders, no old copy remains.
- Click CTA and confirm main modal switches to waiting state and all close/back/interaction paths are blocked.
- Cancel Meta popup: confirm cancellation error and retry.
- Close Meta popup on final screen without Finish: confirm specific "Pendaftaran belum selesai" error and retry.
- Complete Meta flow with Finish: confirm processing state, success screen with real number, and list refresh.
- Force a backend failure after token exchange: confirm stage-appropriate error and retry without duplicate channel.
- Success: click `Atur Saluran`, confirm existing setup modal opens for the new channel; click `Selesai`, confirm list shows the channel.
- Regression: Baileys QR/pairing, channel setup modal, permission-restricted users, and manual Cloud API connect rejected by the API.

If Meta credentials or popup testing are unavailable in the local environment, report the exact blocker and ask the owner before calling verification complete. Do not substitute a static screenshot for the popup cases.

## 6. Execution phases

### Phase 0 - Owner confirmation
- [x] Confirm modal vs route decision. Recommended: stay in modal with `channel=whatsapp` payload.
- [x] Confirm success screen reuses existing `Pengaturan Saluran` modal for label and agent.
- [x] Confirm lock behavior and explicit cancel confirmation.
- [x] Confirm final Indonesian copy.

### Phase 1 - Frontend flow and screens
- [x] Add payload-driven instruction config and component.
- [x] Add explicit Embedded Signup flow state machine.
- [x] Lock modal during active flow.
- [x] Handle all Meta event cases and strict origin validation.
- [x] Add waiting, processing, success, and error screens.
- [x] Remove old marketing copy from the flow.
- [x] Keep manual and Baileys flows intact.

### Phase 2 - Backend reliability
- [x] Add stage-aware error contract.
- [x] Add bounded retry for post-exchange Meta calls.
- [x] Add idempotent same-tenant success on retry.
- [x] Fix duplicate error message for same tenant vs other tenant.
- [x] Return safe channel summary for the success screen.

### Phase 3 - Verification and docs
- [x] Extend self-check scripts.
- [x] Run tsc, lint, encoding, and browser cases.
- [x] Build and verify on the monorepo test stack.
- [x] Amend PRD 15 with the final contract and flow.
- [x] Commit and deploy only after owner approves the plan.

## Execution notes

Implemented 2026-12-22:
- New `connect-flow-config.ts`, `embedded-signup-flow.tsx`,
  `lib/embedded-signup-flow.ts`; Saluran page add flow rewired; manual and
  Baileys paths preserved.
- Meta origin check allows HTTPS `facebook.com` and subdomains such as
  `www.facebook.com` and `web.facebook.com`, while rejecting
  `evilfacebook.com` and non-HTTPS origins.
- Backend `connect.ts` returns stage metadata, retries transient post-exchange
  Meta failures, handles same-tenant idempotent success and duplicate messages,
  and returns the extended safe `ConnectResult`.
- Browser-verified with local dev server and stubbed Facebook SDK / connect
  response: dynamic instruction copy, waiting lock (no X, backdrop, Escape,
  or Kembali), cancel confirmation, FINISH-without-code error, retry, success
  screen, and `Atur Saluran` opening the setup modal.
- Local API-verified against the clone DB: idempotent same-tenant Embedded
  Signup channel returned existing channel; same-tenant non-embedded duplicate
  returned workspace-specific message; cross-tenant duplicate returned
  workspace-other message.
- Automated: `npx tsc --noEmit -p apps/dashboard`, other app tsc checks,
  `npm run lint -w apps/dashboard`, `npm run check:encoding`,
  `npm run check:embedded-signup`, `npm run check:embedded-signup-flow`.

Build verified in Daytona (v0 large sandbox, compile-mode Next build passed)
and deployed live on `csq-dashboard` (deploy `dep-dckvcck0916s73c6ep20`,
status live). Sandbox deleted after verification.

Not verified: real Meta Embedded Signup popup end-to-end, because the local
environment has no `META_APP_ID` / `META_EMBEDDED_SIGNUP_CONFIG_ID` / Meta
test credentials. Owner or test environment must exercise the real popup
once after deploy.

Follow-up 2026-12-22 (owner decision): removed the "Atur manual dengan
kredensial sendiri" link, manual credential form, Callback URL/Verify Token
panel, rotate-webhook-token route, CloudForm types, and manual Cloud API
connect branch in `connect.ts`. `POST /api/dashboard/channels/connect` now
requires Embedded Signup for Cloud API. Existing legacy channel rows remain
readable and usable.

Follow-up 2026-12-22 (owner decision, Cekat reference): the add-channel
popup now shows only the two channel options (`WhatsApp Business API
(Official)` and `WhatsApp Pribadi`). Selecting an option navigates to the
new page `/dashboard/saluran/baru?channel=whatsapp` or
`?channel=whatsapp-pribadi`. The official flow is a full-page instruction
page with numbered steps and CTA; the personal flow is a full-page Baileys
pairing flow. Success opens the existing Pengaturan Saluran modal through
`/dashboard/saluran?setup=<channelId>`. Browser-verified popup options,
new-page navigation, official instruction page, personal page, and
success-to-setup transition.

Follow-up 2026-12-22 (owner correction): restored the option card copy in the
add-channel popup and replaced the hand-made official page with the Cekat.AI
`/inboxes/new-inbox` layout: full-page `Petunjuk`, five illustrated steps
using the Cekat step images, no header bar and no CTA button. The Meta
Embedded Signup popup now opens automatically on arrival; the Facebook SDK is
preloaded when the add popup opens. Browser-verified the illustrated page and
absence of the CTA button.

Follow-up 2026-12-22: `/dashboard/saluran/baru` is the only visible URL. The
channel type travels in the Next data request payload (`router.push(url, as)`),
matching Cekat's hidden-query pattern.

## 7. Explicitly out of scope

- Rebuilding Baileys pairing UI.
- Changing channel limit or billing behavior.
- Adding new channel types beyond the payload registry shape.
- Adding a resumable onboarding draft table.
- Changing the production monolith or production database.

# 34. Baileys Pairing Reliability (owner request 2026-12-03)

Status: **implemented** (2026-12-03), owner-approved. Part A and Part B are
live on the worker and dashboard; the real-world acceptance test (Titik Nol
"Admin 3" pairing) is the owner's to run.

Implementation commits: `ea539ed` (both parts), `46c6ebb` (code issued once
per socket - a bug the live test caught: the code was being re-requested on
every QR refresh, silently invalidating the code being typed).

Live verification on the clone (2026-12-03):

- CODE pairing on the Toko Kopi test channel returned an 8-character code
  through the connect response and the polling route; the worker logged
  `pairing code issued (CODE method)` and the code value appears in no log
  line.
- Regenerate on a live pairing socket issues a fresh code
  (`existing=true` in the log).
- The Saluran dialog shows the method switch, the number field, the code with
  "Berlaku sekitar 3 menit lagi", Salin, and Buat Kode Baru.
- The worker resolves the WA version from the live `sw.js`
  (`2.3000.1057098192` at test time).

Remaining for the owner: none - the real-world acceptance passed on 2026-12-03:
ATTCOS "WA Personal" (6285113136575) paired with the pairing code. Worker log:
`07:21:05 pairing code issued (CODE method)` (one issuance, no rotation),
`07:21:35 CLOSE 515 -> restart required, reconnecting to finish the login`,
`07:21:39 OPEN - marking channel CONNECTED` - 34 seconds from code to
connected, no re-scan.

## Problem

Two pairing defects on the Baileys channel, evidenced by the Titik Nol English
Course tenant (channel "Admin 3", number 6285231695940):

1. **The QR window is shorter than a heavy phone takes to link.** Evidence
   (worker log 2026-12-03 03:28): the QR rotated every 20s and the socket
   closed with `QR refs attempts ended` (close 408) at 03:31:25, 2 minutes 40
   seconds after connect. No pair-success ever arrived. The channel's history:
   7 CONNECT commands all DONE (a QR was shown every time) and zero saved
   credentials - not a single registration completed. Root cause is the QR
   ref pool in Baileys (`lib/Socket/socket.js`): the first QR lives
   `qrTimeout || 60000`, every refresh after `qrTimeout || 20000`, and when
   the server's fixed ref list runs out the library ends the socket. With the
   defaults that is roughly 140-160 seconds total. On an account with a large
   chat history the phone's "linking device" step alone takes longer than
   that, so the pairing dies before the scan is accepted.
2. **There is no camera-free linking method.** Scanning a QR from a phone
   camera is friction for desktop operators and is exactly the step that
   fails on slow devices. WhatsApp's own answer for that case is the
   phone-number pairing code: an 8-character one-time code typed on the
   phone (WhatsApp Help Center, "How to link a device with phone number",
   fetched 2026-12-03). Baileys supports it
   (`sock.requestPairingCode(phoneNumber)`).

Reference behavior the product must mirror (owner's description of real
WhatsApp Web, confirmed by protocol): the companion session goes live ~1
second after the scan is accepted (pair-success, then a 515 restart, then
re-login), while the phone continues its own long loading. If the phone later
fails, WhatsApp revokes the registration server-side and the companion gets
401 - that unpair is correct behavior, not a defect. Our 515 fix (commit
`b1e561a`, 2026-12-01) already completes this flow; the ATTCOS pairing proved
it end to end.

## Research (2026-12-03)

Official WhatsApp rules (WhatsApp Help Center, fetched 2026-12-03):

- "How to link a device with phone number": one-time 8-character code; enter
  the primary account's number; confirm the device name on the phone; then
  type the code. "This feature is currently only available on WhatsApp for
  Windows and WhatsApp Web" - Baileys impersonates WhatsApp Web, so the path
  is available to us.
- Same limits as QR: up to four linked devices; the primary phone must be
  used at least every 14 days or linked devices log out; linked devices are
  disconnected after 30 days of inactivity.
- Phone-side flow: WhatsApp > Perangkat Tertaut > Tautkan perangkat >
  "Tautkan dengan nomor telepon" (Link with phone number instead), or tap the
  "Enter code to link new device" notification.

Baileys mechanics (official docs at baileys.wiki + installed 7.0.0-rc14
source, verified locally):

- `requestPairingCode(phoneNumber, customPairingCode?)` exists in rc14
  (`lib/Socket/socket.js:596`). It must be called once the socket is
  connecting (the `connection.update` event carrying `qr`), not immediately
  after socket creation, and only when `authState.creds.registered` is false.
- Phone number must be E.164 digits only: country code, no `+`, `()`, `-`, or
  spaces. `628123456789`, not `+62 812 ...`.
- The QR events still fire in pairing-code mode; the docs say to ignore them
  (do not render the QR while pairing by code).
- The pairing code is time-limited: WhatsApp regenerates it server-side.
  Community observation is roughly a 3-minute validity, explicitly not a
  protocol guarantee - the product must show an expiry and a regenerate
  action, never assume a fixed number.
- `qrTimeout` is a documented config option (`Types/Socket.d.ts:71`); setting
  it raises the life of the first QR and every refresh. The server still
  hands out a fixed number of refs, so the total window scales with
  qrTimeout (default ~140-160s; at 120s per QR roughly 10 minutes).

Known Baileys pairing-code risks (GitHub, checked 2026-12-03):

- #2512: after the code is confirmed the server sends 515 - handled by our
  existing 515 fix (`b1e561a`); the reported failure mode was clients treating
  515 as fatal, which we no longer do.
- #2600: "Invalid buffer" crash in `toRequiredBuffer` on the
  `link_code_companion_reg` path for some inputs - must be caught and surfaced
  as a clean error, not a worker crash.
- #2737: `companion_reg_refresh` notification unhandled in rc13/rc14 (grep of
  our installed lib confirms it is absent). Our QR pairings succeed without
  it, but the pairing-code path may hit it; a hung code request (no
  pair-success within the command deadline) must degrade to "regenerate",
  never hang silently.
- OpenWA #1666: some accounts reject a pairing whose companion platform
  display name is non-standard. We ship the Baileys default
  (macOS Chrome), which is the standard name other deployments validated.

## Part A: extend the QR pairing window

Change: pass `qrTimeout: 120_000` in the worker's `makeWASocket`
(`packages/core/src/services/baileys.ts`). One line.

Behavior after the change:

- Each QR (first and refreshes) lives 120 seconds instead of 20; the total
  pairing window stretches from ~140 seconds to ~10 minutes, bounded by the
  server's ref count.
- The dashboard already polls the live QR (`/api/dashboard/channels/[id]/qr`,
  rotates into the Saluran page), so the visible QR stays current; only the
  expiry budget changes.
- The connect command's own 25s deadline and the runtime QR streaming loop
  are untouched; a slow pairing simply keeps refreshing past the command
  result.

Risks: a pairing socket now idles up to ~10 minutes per attempt instead of
2.5; one socket per pairing attempt is negligible against the 5-socket
memory cap (`MAX_SOCKETS_PER_INSTANCE`). No other behavior changes.

## Part B: phone-number pairing code

### User flow (Saluran page, Bahasa Indonesia UI)

1. On a Baileys channel's pairing dialog, two options: "Scan QR" (current)
   and "Kode Pairing".
2. Kode Pairing asks for the WhatsApp number to link (prefilled with the
   channel's stored number when present). The number is normalized with the
   existing `normalizePhone` rule (08xx -> 628xx, digits only).
3. The worker starts a pairing socket, waits for the connecting event, calls
   `requestPairingCode(number)`, and streams the 8-character code back
   through the same channel-command result the QR uses.
4. The dialog shows the code with copy-to-clipboard, the phone-side steps
   (WhatsApp > Perangkat Tertaut > Tautkan perangkat > Tautkan dengan nomor
   telepon), a countdown based on the ~3-minute observed validity, and a
   "Buat kode baru" (regenerate) action that starts a fresh request.
5. On success the channel flips to CONNECTED through the existing 515
   reconnect; the dialog closes exactly like the QR flow.

### API surface (minimal, mirrors the existing QR path)

- `POST /api/dashboard/channels/connect` gains an optional
  `method: "QR" | "CODE"` (default QR) and, for CODE, `pairingNumber`.
- The channel-command `result` gains `code: string | null` (schema extended,
  old rows unaffected).
- `GET /api/dashboard/channels/[id]/qr` returns `{ qr, code, open }` - the
  Saluran page keeps polling one endpoint for both methods.

### Security

- The pairing code is a login secret, identical in power to the QR: it is
  gated by the same per-channel KELOLA grant as the live QR route, never
  written to worker logs, and never returned by any staff-readable GET that
  is not already QR-gated.
- The connect audit row records `method` ("QR" or "CODE"); the code itself
  is not stored in the audit log.

### Edge cases

- `creds.registered` already true (a session resumed): no code is requested;
  the flow behaves like a normal reconnect.
- Code requested but the number typed on the phone is wrong or the phone
  never confirms: the command deadline lapses; the UI offers regenerate.
- `requestPairingCode` throws (the #2600 class of failure): the command FAILS
  with a clean Indonesian error; the worker must not crash.
- Pairing hangs with no pair-success (#2737 class): regenerate is the
  fallback; the socket is capped by the existing 10-close dead-session rule
  and the lease system.
- Number format invalid: 400 with the existing validation message.
- Concurrency: the sockets map and lease already enforce one pairing socket
  per channel; a second connect request on the same channel reuses the live
  socket, exactly like the QR flow today.

## Non-goals

- No change to credential persistence, session lifetime, or the reconnect
  model (creds in DB, restart = re-login, no re-pair).
- No change to Cloud API channels; they do not use this flow at all.
- No automatic QR-to-code fallback; the owner picks the method.
- No retry robot: the regenerate action is a human click.

## Acceptance criteria

1. With `qrTimeout: 120_000`, a QR stays scannable for at least 8 minutes on
   a fresh pairing; the worker log shows refreshes at 120s intervals.
2. Kode Pairing on a test channel returns an 8-character code visible in the
   Saluran dialog, and the channel reaches CONNECTED after entering the code
   on the phone, with the 515 reconnect logged.
3. The code is absent from worker logs and audit rows.
4. Regenerate produces a new code without restarting the pairing socket.
5. A rejected or expired code never leaves the channel CONNECTED, and the
   dialog says so in Indonesian.
6. Titik Nol "Admin 3" pairs successfully using one of the two methods
   (the primary real-world acceptance test; QR with the extended window is
   expected to be sufficient on its own).
7. tsc, lint, encoding pass; worker + dashboard deployed and live-verified.

## Rollout

Worker and dashboard deploy together (socket option + API/UI). Live test on
the clone tenants first (Titik Nol "Admin 2" is a free slot for CODE testing),
then the owner's real attempt on "Admin 3". The 2026-12-01 incident report
(`docs/report/2026-12-01-baileys-405-qr-incident.md`) gets a follow-up note
linking this PRD once the fixes land.

## Open questions for the owner

- None blocking. (Default choices: 120s QR life; code shown with a 3-minute
  countdown and regenerate; both methods offered in the same dialog.)

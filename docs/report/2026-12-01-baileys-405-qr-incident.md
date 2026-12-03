# Baileys 405 QR incident (2026-12-01)

Status: fixed and live. Worker commits `4ed8db0`, `02b9c98`, `3942658`; dashboard
commit `4ed8db0`.

## Symptom

Every Baileys channel on the monorepo clone stopped working around 2026-12-01
00:09 UTC. Worker logs showed a connect/close loop:

```
CLOSE code=405  (lastDisconnect "Connection Failure")
reconnect attempt 2478 in 230616ms
```

The dashboard still showed "Terhubung" for Titik Nol "Admin 3" while sends
failed, and generating a QR for any channel returned
`QR tidak terbentuk (closeCode=405)`.

## Root cause

WhatsApp raised the minimum accepted WhatsApp Web version. Baileys announces a
`2.3000.<revision>` version during the handshake; a revision below the floor is
rejected with close code 405 (`client_too_old`) before any QR exists.

`fetchLatestBaileysVersion()` scrapes the maintainers' GitHub file, which on
2026-12-01 still served `2.3000.1043857760` with `isLatest: true` while WhatsApp
already required a newer revision. Upstream issue
[WhiskeySockets/Baileys #2679](https://github.com/WhiskeySockets/Baileys/issues/2679)
documents the same cutoff (floor raised ~2026-11-30 22:46 UTC, full refusal by
2026-12-01 00:22 UTC) and the same fix.

Evidence collected locally, 2026-12-01 07:40 UTC, fresh unregistered identity,
no saved creds:

| version passed to `makeWASocket` | result |
|---|---|
| `2.3000.1043857760` (upstream fetch) | CLOSE 405 |
| `2.3000.1054953954` (probe) | QR received |
| `fetchLatestWaWebVersion()` -> `2.3000.1056658690` | QR received, `isLatest: true` |

The storm (about 2,478 attempts) was our own heartbeat bypassing the M9 backoff,
which turned the version rejection into a hot loop and got the device throttled.

## Fixes

1. `4ed8db0` worker: the 20s heartbeat no longer reconnects a channel that has a
   scheduled backoff timer; explicit connects cancel the timer; disconnect and
   shutdown clear timers and counters. A session that closes 10 times without a
   single OPEN is declared dead (`markSessionDead`: DISCONNECTED, creds
   cleared), so a stale "Terhubung" row self-corrects.
2. `4ed8db0` dashboard: the connect route deletes a channel it created in the
   same request when the QR never forms, so failed attempts stop accumulating
   duplicate DISCONNECTED rows.
3. `02b9c98` worker: `resolveWaVersion` prefers a pinned known-good version and
   only trusts the maintainers' upstream fetch when it is newer than the pin,
   with `WA_WEB_VERSION` as an env override.
4. `3942658` worker: prefer `fetchLatestWaWebVersion()` (live revision from
   WhatsApp's own `sw.js`) when `isLatest` is true, because a pinned constant
   rots like the upstream file did. Order: env, live `sw.js`, pin, upstream.

## Retracted claim

An earlier fix (`3703eb6`, reverted in `f2390eb`) closed other pending QR
sockets on the assumption that WhatsApp allows only one pending pairing per
IP. That was an inference from a single observation, not a sourced rule, and it
is wrong: a controlled test opened two concurrent fresh pairings from the same
IP with the same version and both received a QR. The Admin 2 405s during the
ATTCOS pairing window are attributed to residual throttling from the storm.

## Follow-up 2026-12-03 (PRD 34)

The QR window root cause of the Titik Nol pairing failures (408 before
pair-success on accounts that link slowly) was fixed together with the
phone-number pairing code method: `qrTimeout: 120_000` and the CODE flow.
The pairing-code request no longer requires a live scan, and the code is
issued once per socket with an explicit regenerate. See
`docs/prd/34-baileys-pairing-reliability.md`.

## Manual data correction

Titik Nol "Admin 3" was manually set to DISCONNECTED with its Baileys creds
deleted (audit action `channel.session_dead`), after the owner confirmed the
session was actually dead while the dashboard still showed it connected. The
"Admin 2" duplicate row from the failed attempts was left for the owner to
delete or reuse.

## Follow-up

- If 405 returns, check the logged `[baileys] WA version ... (source)` line
  first: `live sw.js` means the version is fresh and the block is something
  else; `pinned known-good` with 405 means the pin rotted and the `sw.js`
  fetch failed.
- `WA_WEB_VERSION` on the worker overrides everything without a deploy.

// Assert-based self-check for the Baileys close handling (2026-11-08 fix).
// Run:
//   npx tsx scripts/self-check-baileys-close.ts
// No database needed: disconnectCode/isFatalDisconnect are pure.
//
// Why this exists: a production incident (2026-11-07, Render logs) showed a
// dead WhatsApp session (code 401) reconnect-churning forever because stale
// creds were never cleared, while the dashboard kept showing "Terhubung".
// The close handler classifies codes into fatal (clear creds, mark
// DISCONNECTED, stop), replaced (440: stand down, keep creds - another
// connection took over, possibly our own successor), and transient
// (auto-reconnect). This pins the classification AND the runtime enum
// values, so a package update that shifts a code can't silently reopen the
// bug.
import { DisconnectReason } from "@whiskeysockets/baileys";
import {
  BAD_SESSION_MAX_RETRIES,
  badSessionIsFatal,
  disconnectCode,
  isFatalDisconnect,
  reconnectDelayMs,
} from "../packages/core/src/services/baileys";

// @hapi/boom-shaped error, parsed with Zod at the boundary (no `as` casts).
const boom = (statusCode: number): { output: { statusCode: number } } => ({
  output: { statusCode },
});

const checks: Array<[string, boolean]> = [
  // Runtime enum sanity: the classification below is only correct if these
  // hold at runtime. The .d.ts is types-only - the JS build decides.
  ["DisconnectReason.loggedOut === 401 at runtime", DisconnectReason.loggedOut === 401],
  ["DisconnectReason.connectionReplaced === 440 at runtime", DisconnectReason.connectionReplaced === 440],
  ["DisconnectReason.badSession === 500 at runtime", DisconnectReason.badSession === 500],
  ["DisconnectReason.forbidden === 403 at runtime", DisconnectReason.forbidden === 403],
  ["DisconnectReason.restartRequired === 515 at runtime", DisconnectReason.restartRequired === 515],
  ["DisconnectReason.timedOut === 408 at runtime", DisconnectReason.timedOut === 408],
  // disconnectCode parses the boom shape.
  ["disconnectCode(boom 401) === 401", disconnectCode(boom(401)) === 401],
  ["disconnectCode(non-boom) === undefined", disconnectCode({}) === undefined],
  // Fatal: session is dead server-side - must NOT auto-reconnect.
  ["401 loggedOut is fatal", isFatalDisconnect(disconnectCode(boom(401)))],
  ["403 forbidden is fatal", isFatalDisconnect(disconnectCode(boom(403)))],
  // 500 badSession is a deploy-time "Stream Errored" first, corrupt session
  // only after repeated failures (owner incident 2026-11-26: a worker deploy
  // closed the socket with 500 and the fatal classification wiped a freshly
  // paired channel's creds). The strike counter decides, not the code alone.
  ["500 badSession is NOT immediately fatal", !isFatalDisconnect(disconnectCode(boom(500)))],
  ["badSessionIsFatal(0) is false", !badSessionIsFatal(0)],
  ["badSessionIsFatal(1) is false", !badSessionIsFatal(1)],
  ["badSessionIsFatal(2) is false", !badSessionIsFatal(2)],
  ["badSessionIsFatal(BAD_SESSION_MAX_RETRIES) is true", badSessionIsFatal(BAD_SESSION_MAX_RETRIES)],
  // 440 is NOT fatal: another connection replaced this one (often our own
  // successor) - the creds may still be valid, so the handler stands down
  // without deleting them. Deleting them here caused a creds-wipe every
  // conflict cycle in the 2026-11-08 churn incident.
  ["440 connectionReplaced is stand-down, NOT fatal", !isFatalDisconnect(disconnectCode(boom(440)))],
  // Transient: auto-reconnect keeps the agent on 24/7.
  ["515 restartRequired is transient", !isFatalDisconnect(disconnectCode(boom(515)))],
  ["408 timedOut is transient", !isFatalDisconnect(disconnectCode(boom(408)))],
  ["428 connectionClosed is transient", !isFatalDisconnect(disconnectCode(boom(428)))],
  ["4101 connectionLost is transient", !isFatalDisconnect(disconnectCode(boom(4101)))],
  ["unparseable close is transient (retry, never strand the channel)", !isFatalDisconnect(disconnectCode(new Error("x")))],
  // M9 reconnect backoff: 5s base doubling to a 5 min cap, jittered to
  // 50-100% of the base so a fleet never reconnects in lockstep.
  ["reconnectDelayMs(1) is 2.5-5s", reconnectDelayMs(1) >= 2_500 && reconnectDelayMs(1) <= 5_000],
  ["reconnectDelayMs(2) is 5-10s", reconnectDelayMs(2) >= 5_000 && reconnectDelayMs(2) <= 10_000],
  ["reconnectDelayMs(3) is 10-20s", reconnectDelayMs(3) >= 10_000 && reconnectDelayMs(3) <= 20_000],
  ["reconnectDelayMs(20) is capped at 2.5-5min", reconnectDelayMs(20) >= 150_000 && reconnectDelayMs(20) <= 300_000],
  ["reconnectDelayMs(0) clamps to the first attempt", reconnectDelayMs(0) <= 5_000],
];

let failed = 0;
for (const [name, ok] of checks) {
  if (ok) {
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${checks.length} checks passed.`);

// Assert-based self-check for the per-account login throttle (audit 2026-11-29
// M2). Run: npx tsx scripts/self-check-login-throttle.ts
import { isLocked, recordFailure, reset } from "../packages/core/src/lib/login-throttle";

function main(): void {
  const key = "test:acct";
  reset(key);
  for (let i = 0; i < 9; i++) recordFailure(key);
  console.assert(!isLocked(key), "9 failures must not lock");
  recordFailure(key);
  console.assert(isLocked(key), "10 failures must lock");
  reset(key);
  console.assert(!isLocked(key), "reset must clear");
  console.log("PASS - self-check-login-throttle");
}

main();

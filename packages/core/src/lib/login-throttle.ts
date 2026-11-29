// Per-account login throttling (audit 2026-11-29 M2). The per-IP limiters
// alone let a distributed credential-stuffing campaign hit one email from
// rotating IPs. This helper adds a second, IP-independent layer: a sliding
// window of failures per account key.
//
// Contract:
// - key: caller-chosen stable account identity (e.g. `api-token:<email>`,
//   `api-refresh:<userId>`). The caller must namespace keys per realm so one
//   realm cannot lock out another.
// - recordFailure(key): append one failure. Old entries are pruned.
// - isLocked(key): true while 10 failures sit inside the last 15 minutes.
// - reset(key): clear the window after a successful login.
// In-process and per-instance, same trade-off as rate-limit.ts: correct at
// one instance per service (the current topology).

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

const failures = new Map<string, number[]>();

function prune(key: string, now: number): number[] {
  const list = (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length === 0) failures.delete(key);
  else failures.set(key, list);
  return list;
}

export function recordFailure(key: string): void {
  const now = Date.now();
  const list = prune(key, now);
  list.push(now);
  failures.set(key, list);
  // Cap the map like rate-limit.ts so random account keys cannot grow it
  // without bound. The key just written is never evicted (its entry is fresh).
  if (failures.size > 5000) {
    for (const [k, v] of failures) {
      if (failures.size <= 4000) break;
      if (v.every((t) => now - t >= WINDOW_MS)) failures.delete(k);
    }
  }
}

export function isLocked(key: string): boolean {
  return prune(key, Date.now()).length >= MAX_FAILURES;
}

export function reset(key: string): void {
  failures.delete(key);
}

// Audit 2026-11-29 L21: cap concurrent SSE streams per user. Each stream
// runs its own Postgres poller, so N open tabs would run N pollers. The cap
// rejects the newest stream with a clear message; polling behaviour itself is
// unchanged. In-process only - correct at one dashboard instance per service
// (the current topology).
// shortcut: per-instance only, same trade-off as rate-limit.ts

const MAX_STREAMS_PER_USER = 3;

const active = new Map<string, Set<symbol>>();

// Returns a release function, or null when the user already has the maximum
// number of open streams.
export function acquireStreamSlot(userId: string): (() => void) | null {
  const slots = active.get(userId) ?? new Set<symbol>();
  if (slots.size >= MAX_STREAMS_PER_USER) return null;
  const token = Symbol("sse-stream");
  slots.add(token);
  active.set(userId, slots);
  return () => {
    slots.delete(token);
    if (slots.size === 0) active.delete(userId);
  };
}

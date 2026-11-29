import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

// Minimal data-fetch hook for the admin BFF. Same contract as the
// dashboard's useApi: url + loading + error + refresh. Cookie-based auth
// (the admin session rides the NextAuth cookie automatically).

// Cross-page response cache: every console page mounts its own shell and
// its own fetches, so without this the header/strip state flashes default
// values ("Worker OK", 0 counts) before the refetch lands on each
// navigation. Entries live for the session and revalidate on every mount;
// a failed revalidation keeps the last good data instead of flashing.
const responseCache = new Map<string, unknown>();

// A crashed route returns a plain-text error page, not the JSON envelope -
// parse defensively so the UI shows a readable message instead of a JSON
// tokenizer error.
const envelopeSchema = z.object({
  success: z.boolean().optional(),
  error: z.object({ message: z.string().optional() }).optional(),
  data: z.unknown().optional(),
});

function readEnvelope(res: Response): Promise<
  { ok: true; data: unknown } | { ok: false; message: string }
> {
  return res.text().then((text) => {
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null; // plain-text error page, e.g. a 500
    }
    const body = envelopeSchema.safeParse(parsed);
    if (!res.ok || !body.success || !body.data?.success) {
      return {
        ok: false,
        message:
          body.data?.error?.message ?? `Failed to load data (HTTP ${res.status}).`,
      };
    }
    return { ok: true, data: body.data.data };
  });
}

export function useAdminApi<T>(url: string): {
  data: T | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
} {
  const [data, setData] = useState<T | null>(() => (responseCache.has(url) ? (responseCache.get(url) as T) : null));
  const [loading, setLoading] = useState(!responseCache.has(url));
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    let active = true;
    fetch(url, { credentials: "same-origin" })
      .then((res) => {
        // 401 = the session died or was revoked: drop everything cached.
        if (res.status === 401) clearAdminApiCache();
        return readEnvelope(res);
      })
      .then((result) => {
        if (!active) return;
        if (result.ok) {
          responseCache.set(url, result.data);
          setData(result.data as T);
          setError(null);
        } else {
          setError(result.message);
        }
      })
      .catch(() => {
        if (active) setError("Failed to load data.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [url, nonce]);

  return { data, loading, error, refresh };
}

// Mutations invalidate every cached GET: the console's write endpoints all
// mutate list/state data the pages re-render from, so a stale cache after a
// successful write would show pre-action state until the next navigation.
// Audit 2026-11-29 L25: also called on sign-out and on any 401, so the
// module cache never hands the next operator the previous one's data.
export function clearAdminApiCache(): void {
  responseCache.clear();
}

// POST/PUT/PATCH/DELETE helper that returns the parsed envelope.
export async function adminFetch<T>(
  url: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown
): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await readEnvelope(res);
  if (!result.ok) {
    throw new Error(result.message);
  }
  clearAdminApiCache();
  return result.data as T;
}


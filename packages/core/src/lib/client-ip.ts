// Client-IP extraction for rate limiting (audit run-1,
// apiv1.auth.xff-ratelimit-bypass; audit 2026-11-29 M1). The repo's own nginx
// APPENDS the real client IP after any client-supplied X-Forwarded-For values
// ($proxy_add_x_forwarded_for), so the FIRST XFF element is attacker-controlled
// and must never key a rate limit. X-Real-IP is NOT trusted: on the current
// hosting nothing sets it, so a client can send any value and mint a fresh
// bucket per request.
// Trust order: the LAST XFF element (the hop our edge appended, present only
// when the deployment sets the header), then the socket address, then
// "unknown" (shared bucket - fail closed, never spoofable into unlimited fresh
// buckets). Closes the spoofing hole for every consumer: the WhatsApp webhook,
// api token/refresh, dashboard login, and admin login.
// Accepts the structural subset NextAuth passes to authorize() as well as
// full NextApiRequest.
type IpHeaders = {
  headers?: Record<string, unknown> | undefined;
  socket?: { remoteAddress?: string | null | undefined } | undefined;
};

export function clientIp(req: IpHeaders): string {
  const xff = req.headers?.["x-forwarded-for"];
  const raw = Array.isArray(xff) ? xff[0] : xff;
  if (typeof raw === "string" && raw) {
    const hops = raw.split(",").map((h) => h.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  const socketAddress = req.socket?.remoteAddress;
  if (typeof socketAddress === "string" && socketAddress) return socketAddress;
  return "unknown";
}

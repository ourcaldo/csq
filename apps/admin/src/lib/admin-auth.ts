import type { NextApiRequest, NextApiResponse } from "next";
import type { GetServerSideProps, GetServerSidePropsContext } from "next";
import type { GetServerSidePropsResult } from "next";
import type { NextAuthOptions, Session } from "next-auth";
import { getServerSession } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { z } from "zod";
import prisma from "@attcos/core/lib/db";
import { withSystemContext } from "@attcos/core/lib/tenant-context";
import { hashPassword, verifyPassword } from "@attcos/core/lib/password";
import { checkRateLimit } from "@attcos/core/lib/rate-limit";
import { isLocked, recordFailure, reset } from "@attcos/core/lib/login-throttle";
import { clientIp } from "@attcos/core/lib/client-ip";
import { apiError, type ApiResponse } from "@attcos/core/types/api";

// The admin auth realm (PRD 13). Everything mirrors the tenant realm's
// pattern (core/lib/auth.ts) but against the AdminUser table with its own
// session shape and cookie secret - the two realms can never cross.

const signInSchema = z.object({
  email: z.string().trim().toLowerCase().email().min(1),
  password: z.string().min(1),
});

export const adminAuthOptions: NextAuthOptions = {
  session: { strategy: "jwt" },
  // SEC-5 (PRD 16): a distinct cookie name so the admin realm's session can
  // never collide with the tenant realm's, even if the two ever share a host.
  cookies: {
    sessionToken: {
      name:
        process.env.NODE_ENV === "production"
          ? "__Secure-attcos.admin.session-token"
          : "attcos-admin-session-token",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
      },
    },
  },
  providers: [
    CredentialsProvider({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        // SEC-5 (PRD 16): per-IP rate limit on the operator login.
        // clientIp = LAST X-Forwarded-For element (the hop our edge
        // appended) -> socket address -> "unknown"; X-Real-IP is never
        // trusted (audit run-1, apiv1.auth.xff-ratelimit-bypass).
        const ip = clientIp(req);
        if (!checkRateLimit(`admin-auth:${ip}`, 10, 60_000)) return null;

        const parsed = signInSchema.safeParse({
          email: credentials?.email,
          password: credentials?.password,
        });
        if (!parsed.success) return null;
        const { email, password } = parsed.data;

        // AdminUser lookups cross no tenant but run before any request
        // context exists: bypass context (PRD 16 SEC-1). Unknown emails
        // still burn a bcrypt round (SEC-5 timing equalization).
        return withSystemContext(async () => {
          // Audit 2026-11-29 M2: second, IP-independent throttle keyed by
          // the account - the per-IP bucket above cannot stop a
          // distributed stuffing campaign aimed at one email.
          const accountKey = `admin-auth-email:${email}`;
          if (isLocked(accountKey)) return null;

          const admin = await prisma.adminUser.findUnique({ where: { email } });
          const ok = await verifyPassword(
            password,
            admin?.passwordHash ?? (await hashPassword(password))
          );
          if (!admin || !ok) {
            recordFailure(accountKey);
            // Audit 2026-11-29 M26: failed operator logins leave a trace on
            // the Audit page (target = the attempted email).
            await auditAdminAction({
              adminId: admin?.id ?? null,
              email,
              action: "admin.login_failed",
              targetType: "Login",
              targetId: email,
              afterValue: { ip },
            });
            return null;
          }
          reset(accountKey);
          await auditAdminAction({
            adminId: admin.id,
            email: admin.email,
            action: "admin.login",
            targetType: "Login",
            targetId: admin.email,
            afterValue: { ip },
          });
          return {
            id: admin.id,
            email: admin.email,
            name: admin.name,
            passwordChangedAt: admin.passwordChangedAt?.toISOString() ?? null,
          };
        });
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user && user.id) {
        token.adminId = user.id;
        token.passwordChangedAt = user.passwordChangedAt ?? null;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.adminId;
        session.user.passwordChangedAt = token.passwordChangedAt ?? null;
      }
      return session;
    },
  },
  pages: { signIn: "/login" },
};

export async function getAdminSession(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<Session | null> {
  return getServerSession(req, res, adminAuthOptions);
}

// SSR guard for /admin/* - mirrors the tenant realm's withAuth: no Next.js
// middleware (PRD 23B.6 pattern), the page itself redirects. Passes the
// session to SessionProvider so the shell never renders a placeholder user.
type AdminSessionProp = { session?: Session };

export function withAdminAuth<P extends Record<string, unknown> = Record<string, unknown>>(
  handler: (ctx: GetServerSidePropsContext) => Promise<GetServerSidePropsResult<P>>
): GetServerSideProps<P & AdminSessionProp> {
  return async (ctx: GetServerSidePropsContext) => {
    const session = await getServerSession(ctx.req, ctx.res, adminAuthOptions);
    if (!session || !session.user?.id) {
      return {
        redirect: { destination: "/login", permanent: false },
      };
    }
    if (!(await adminPasswordStampValid(session.user.id, session.user.passwordChangedAt))) {
      return {
        redirect: { destination: "/login", permanent: false },
      };
    }
    const result = await handler(ctx);
    if (!("props" in result)) return result;
    const props = await result.props;
    // JSON round-trip drops undefined fields (Next.js refuses to serialize them).
    const serialized: Session = JSON.parse(JSON.stringify(session));
    return { ...result, props: { ...props, session: serialized } };
  };
}

// Audit an operator mutation (PRD 13: every admin write lands here with
// actor + before/after). Call AFTER the mutation succeeds so the log never
// records an action that did not happen.
// Audit 2026-11-29 L26: audit-write failures used to vanish into stdout
// only. In-process counter (per instance, like rate-limit.ts) surfaced on
// the Operations page so a silently broken trail is visible.
let auditWriteFailures = 0;

export function getAuditWriteFailures(): number {
  return auditWriteFailures;
}

export async function auditAdminAction(input: {
  // Nullable: login-failure events have no AdminUser row (unknown email).
  adminId: string | null;
  email: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  beforeValue?: unknown;
  afterValue?: unknown;
}): Promise<void> {
  await prisma.adminActionLog
    .create({
      data: {
        adminId: input.adminId,
        // Snapshot the actor (audit run-1): the log must stay attributable
        // after the AdminUser row is gone (FK is SetNull).
        adminEmail: input.email,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        beforeValue: input.beforeValue === undefined ? undefined : (input.beforeValue as object),
        afterValue: input.afterValue === undefined ? undefined : (input.afterValue as object),
      },
    })
    .catch((err: unknown) => {
      auditWriteFailures++;
      console.error("[admin] audit log write failed:", err);
    });
}

async function adminPasswordStampValid(
  adminId: string,
  tokenStamp: string | null | undefined
): Promise<boolean> {
  const admin = await withSystemContext(async () =>
    prisma.adminUser.findUnique({
      where: { id: adminId },
      select: { passwordChangedAt: true },
    })
  );
  if (!admin) return false;
  return (tokenStamp ?? null) === (admin.passwordChangedAt?.toISOString() ?? null);
}

// Shared BFF boilerplate: authenticate the operator or reject.
export type AdminGuarded = { adminId: string; email: string };
export async function requireAdmin(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<unknown>>
): Promise<AdminGuarded | null> {
  const session = await getAdminSession(req, res);
  if (!session || !session.user?.id) {
    res.setHeader("WWW-Authenticate", "Bearer");
    res.status(401).json(apiError("UNAUTHORIZED", "Admin login required."));
    return null;
  }
  // Re-validate the principal per request (audit run-1,
  // admin-delete-no-session-revocation): the JWT realm is stateless, so a
  // deleted operator's cookie would otherwise stay valid until expiry. One
  // query per admin request also checks the password revocation stamp.
  const admin = await withSystemContext(async () =>
    prisma.adminUser.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true, passwordChangedAt: true },
    })
  );
  if (
    !admin ||
    (session.user.passwordChangedAt ?? null) !==
      (admin.passwordChangedAt?.toISOString() ?? null)
  ) {
    res.setHeader("WWW-Authenticate", "Bearer");
    res.status(401).json(apiError("UNAUTHORIZED", "Admin login required."));
    return null;
  }
  return { adminId: admin.id, email: admin.email };
}

export type { ApiResponse };

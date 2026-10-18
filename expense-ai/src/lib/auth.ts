import { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import CredentialsProvider from "next-auth/providers/credentials";
import prisma from "@/lib/prisma";
import { findUserByEmail, normalizeEmail, upsertSignedInUser } from "@/lib/users";
import { logRouteError } from "@/lib/http";

const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // 30 days

// Must match getToken's detection (used by the withAuth middleware), which keys
// off the NEXTAUTH_URL scheme — not NODE_ENV. Dev-over-https would otherwise
// write "next-auth.session-token" while the middleware reads "__Secure-…".
const useSecureCookies =
  process.env.NEXTAUTH_URL?.startsWith("https://") ?? !!process.env.VERCEL;

const LOCAL_DB_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Prisma connects to a ?host= query parameter in preference to the URL's host, so
// both must be local. Socket paths are refused: a proxy socket can front a remote DB.
function isLocalDatabase() {
  try {
    const url = new URL(process.env.DATABASE_URL ?? "");
    const hostParams = url.searchParams.getAll("host");
    return (
      LOCAL_DB_HOSTS.has(url.hostname) &&
      hostParams.length <= 1 &&
      hostParams.every((host) => LOCAL_DB_HOSTS.has(host))
    );
  } catch {
    return false;
  }
}

// Local-only login so Google OAuth isn't required for dev testing. A dev server
// reachable on the LAN would otherwise let anyone sign in as any user, so it
// needs an explicit opt-in and a local DB, and is never registered in production.
export const isDevCredentialsEnabled =
  process.env.NODE_ENV !== "production" && process.env.ALLOW_DEV_LOGIN === "1" && isLocalDatabase();
const DEV_LOGIN_PASSWORD = (process.env.DEV_LOGIN_PASSWORD ?? "password").trim();

export async function authorizeDevLogin(rawEmail: string, password: string) {
  if (!isDevCredentialsEnabled) return null;
  if (!rawEmail || !password) return null;
  if (password.trim() !== DEV_LOGIN_PASSWORD) return null;

  const email = normalizeEmail(rawEmail);
  if (!email.includes("@")) return null;

  const dbUser = (await findUserByEmail(email)) ?? (await createDevUser(email));
  return { id: dbUser.id, email: dbUser.email, name: dbUser.name };
}

// Existing users keep the name they chose; only a brand-new row gets the local part.
async function createDevUser(email: string) {
  try {
    return await prisma.user.create({ data: { email, name: email.split("@")[0] } });
  } catch (error) {
    // Two parallel first logins race on the unique email; the loser reuses the winner's row.
    const created = await findUserByEmail(email);
    if (created) return created;
    throw error;
  }
}

const devCredentialsProvider = CredentialsProvider({
  id: "dev-credentials",
  name: "Dev Login",
  credentials: {
    email: { label: "Email", type: "email" },
    password: { label: "Password", type: "password" },
  },
  async authorize(credentials) {
    return authorizeDevLogin(credentials?.email ?? "", credentials?.password ?? "");
  },
});

export const authOptions: NextAuthOptions = {
  session: {
    strategy: "jwt",
    maxAge: SESSION_MAX_AGE,
    updateAge: 24 * 60 * 60,
  },
  jwt: {
    maxAge: SESSION_MAX_AGE,
  },
  cookies: {
    sessionToken: {
      name: useSecureCookies
        ? "__Secure-next-auth.session-token"
        : "next-auth.session-token",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: useSecureCookies,
        maxAge: SESSION_MAX_AGE,
      },
    },
  },
  pages: {
    signIn: "/login",
  },
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    }),
    ...(isDevCredentialsEnabled ? [devCredentialsProvider] : []),
  ],
  callbacks: {
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return true;
      // Google sends email_verified as a boolean; a missing or string value is refused too,
      // or an unverified address could sign in to the account that owns it.
      if (typeof profile?.email !== "string" || !profile.email.trim() || profile.email_verified !== true) {
        return "/login?error=EmailNotVerified";
      }
      return true;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.name = token.name as string | null | undefined;
        session.user.email = token.email as string | null | undefined;
        session.user.id = (token.sub ?? token.id) as string;
      }
      return session;
    },
    async jwt({ token, user, account, profile, trigger }) {
      if (account) token.provider = account.provider;
      // Routes resolve users by email, so a dev cookie must die with the gate (e.g. once
      // DATABASE_URL points at live data, or on a server that shares this secret).
      if (token.provider === "dev-credentials" && !isDevCredentialsEnabled) {
        throw new Error("Dev login session rejected: dev login is disabled");
      }
      if (account?.provider === "google") {
        // Defence in depth behind signIn: a Google sign-in must never reach the generic
        // branch below, which would store Google's sub as the user id.
        if (typeof profile?.email !== "string" || !profile.email.trim() || profile.email_verified !== true) {
          throw new Error("Google sign-in refused");
        }
        const dbUser = await upsertSignedInUser(profile.email, profile.name);
        token.sub = dbUser.id;
        token.id = dbUser.id;
        token.email = dbUser.email;
        token.name = dbUser.name;
        return token;
      }
      if (user) {
        token.id = user.id;
        token.sub = user.id;
        token.email = user.email;
        token.name = user.name;
      }

      // The client's update() payload is ignored: the name is re-read from the DB.
      if (trigger === "update" && token.sub) {
        try {
          const row = await prisma.user.findUnique({ where: { id: token.sub }, select: { name: true } });
          if (row) token.name = row.name;
        } catch (error) {
          // A throw here would clear the session cookie and sign the user out.
          logRouteError("Session name refresh error", error);
        }
      }

      return token;
    },
  },
};

import { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import CredentialsProvider from "next-auth/providers/credentials";
import prisma from "@/lib/prisma";
import { findUserByEmail, normalizeEmail, upsertSignedInUser } from "@/lib/users";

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
    async session({ session, token }) {
      if (session.user) {
        session.user.name = token.name as string | null | undefined;
        session.user.email = token.email as string | null | undefined;
        session.user.id = (token.sub ?? token.id) as string;
      }
      return session;
    },
    async jwt({ token, user, account, profile, trigger, session }) {
      if (account) token.provider = account.provider;
      // Routes resolve users by email, so a dev cookie must die with the gate (e.g. once
      // DATABASE_URL points at live data, or on a server that shares this secret).
      if (token.provider === "dev-credentials" && !isDevCredentialsEnabled) {
        throw new Error("Dev login session rejected: dev login is disabled");
      }
      if (account?.provider === "google" && profile?.email) {
        const email = normalizeEmail(String(profile.email));
        const name =
          typeof profile.name === "string" && profile.name
            ? profile.name
            : email.split("@")[0];
        const dbUser = await upsertSignedInUser(email, name);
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

      if (trigger === "update" && session?.name) {
        token.name = session.name;
      }

      return token;
    },
  },
};

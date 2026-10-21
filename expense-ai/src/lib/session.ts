import { getServerSession, type Session } from "next-auth";
import { getToken } from "next-auth/jwt";
import { headers } from "next/headers";
import type { NextRequest } from "next/server";
import { authOptions } from "@/lib/auth";
import { getBearerSession, verifyBearerToken } from "@/lib/mobile-auth-service";

function bearerToken(authorization: string | null): string | null {
  // Header values arrive trimmed, so an empty "Bearer " token reaches us as "Bearer".
  if (authorization && /^bearer(\s|$)/i.test(authorization)) {
    return authorization.slice(6).trim();
  }
  return null;
}

// Web uses the NextAuth cookie; the native app sends a bearer token. When a
// bearer header is present it is authoritative, even if it is invalid, so a
// stale mobile token never silently falls back to some other cookie session.
export async function getAuthSession(): Promise<Session | null> {
  const token = bearerToken((await headers()).get("authorization"));
  if (token !== null) {
    return getBearerSession(token);
  }

  return getServerSession(authOptions);
}

export type StreamAuth = {
  session: Session;
  // The credential's own exp (strict, no clock tolerance), checked again on every stream tick.
  expiresAtMs: number;
  // Set only for bearer tokens carrying the sid claim; the stream re-checks that MobileSession row.
  mobileSessionId: string | null;
};

// Same resolution order as getAuthSession, plus what a long-lived stream needs to re-validate.
export async function getStreamAuth(req: NextRequest): Promise<StreamAuth | null> {
  const token = bearerToken(req.headers.get("authorization"));
  if (token !== null) {
    return verifyBearerToken(token);
  }

  const session = await getServerSession(authOptions);
  if (!session) return null;

  // session.expires is a rolling value; the cookie JWT's exp is when the credential really ends.
  const jwt = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  const expiresAtMs = typeof jwt?.exp === "number" ? jwt.exp * 1000 : Date.parse(session.expires);
  return { session, expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : 0, mobileSessionId: null };
}

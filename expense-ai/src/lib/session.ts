import { getServerSession, type Session } from "next-auth";
import { headers } from "next/headers";
import { authOptions } from "@/lib/auth";
import { getBearerSession } from "@/lib/mobile-auth-service";

// Web uses the NextAuth cookie; the native app sends a bearer token. When a
// bearer header is present it is authoritative, even if it is invalid, so a
// stale mobile token never silently falls back to some other cookie session.
export async function getAuthSession(): Promise<Session | null> {
  const authorization = (await headers()).get("authorization");

  // Header values arrive trimmed, so an empty "Bearer " token reaches us as "Bearer".
  if (authorization && /^bearer(\s|$)/i.test(authorization)) {
    return getBearerSession(authorization.slice(6).trim());
  }

  return getServerSession(authOptions);
}

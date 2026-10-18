import { NextResponse } from "next/server";
import { authorizeDevLogin, isDevCredentialsEnabled } from "@/lib/auth";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { createMobileSession, parseDeviceInfo } from "@/lib/mobile-auth-service";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Mirrors the web dev-credentials login so the app can be tested without
// Google OAuth. Returns 404 unless dev login is enabled (non-production,
// ALLOW_DEV_LOGIN=1 and a local DB), so it is not a live auth bypass.
export async function POST(req: Request) {
  if (!isDevCredentialsEnabled) {
    return NextResponse.json({ message: "Not found" }, { status: 404 });
  }

  try {
    if (await isRateLimited(`mobile-dev:${getClientIp(req)}`, 30, 60)) {
      return NextResponse.json({ message: "Too many attempts, try again shortly" }, { status: 429 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { email, password } = body;
    if (typeof email !== "string" || typeof password !== "string") {
      return NextResponse.json({ message: "email and password are required" }, { status: 400 });
    }

    const user = await authorizeDevLogin(email, password);
    if (!user) {
      return NextResponse.json({ message: "Invalid email or password" }, { status: 401 });
    }

    const tokens = await createMobileSession(user, parseDeviceInfo(body), "dev");
    return NextResponse.json(tokens);
  } catch (error) {
    return errorResponse("POST /api/mobile/auth/dev", error);
  }
}

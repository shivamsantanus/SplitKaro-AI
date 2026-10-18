import { NextResponse } from "next/server";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { createMobileSession, MobileAuthError, parseDeviceInfo, verifyGoogleIdToken } from "@/lib/mobile-auth-service";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Public by design: this is the sign-in step that produces the session.
export async function POST(req: Request) {
  try {
    if (await isRateLimited(`mobile-google:${getClientIp(req)}`, 30, 60)) {
      return NextResponse.json({ message: "Too many attempts, try again shortly" }, { status: 429 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { idToken } = body;
    if (typeof idToken !== "string" || !idToken.trim()) {
      return NextResponse.json({ message: "idToken is required" }, { status: 400 });
    }

    const user = await verifyGoogleIdToken(idToken.trim());
    const tokens = await createMobileSession(user, parseDeviceInfo(body), "google");

    return NextResponse.json(tokens);
  } catch (error) {
    if (error instanceof MobileAuthError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return errorResponse("POST /api/mobile/auth/google", error);
  }
}

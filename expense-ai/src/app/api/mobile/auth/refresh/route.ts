import { NextResponse } from "next/server";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { MobileAuthError, rotateMobileSession } from "@/lib/mobile-auth-service";

export const runtime = "nodejs";

// Authenticated by the refresh token itself; the access token may already be expired.
// Not rate limited: a 256-bit token cannot be guessed, and a 429 here would sign
// out legitimate users who share a carrier NAT IP.
export async function POST(req: Request) {
  try {
    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { refreshToken } = body;
    if (typeof refreshToken !== "string" || !refreshToken) {
      return NextResponse.json({ message: "refreshToken is required" }, { status: 400 });
    }

    return NextResponse.json(await rotateMobileSession(refreshToken));
  } catch (error) {
    if (error instanceof MobileAuthError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return errorResponse("POST /api/mobile/auth/refresh", error);
  }
}

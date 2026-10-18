import { NextResponse } from "next/server";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { revokeMobileSession } from "@/lib/mobile-auth-service";

export const runtime = "nodejs";

// Idempotent: an unknown or already-revoked token still returns 204 so the
// app can always clear its local state.
export async function POST(req: Request) {
  try {
    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { refreshToken } = body;
    if (typeof refreshToken !== "string" || !refreshToken) {
      return NextResponse.json({ message: "refreshToken is required" }, { status: 400 });
    }

    await revokeMobileSession(refreshToken);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse("POST /api/mobile/auth/logout", error);
  }
}

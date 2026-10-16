import { NextResponse } from "next/server";
import { revokeMobileSession } from "@/lib/mobile-auth-service";

export const runtime = "nodejs";

// Idempotent: an unknown or already-revoked token still returns 204 so the
// app can always clear its local state.
export async function POST(req: Request) {
  try {
    const body: unknown = await req.json().catch(() => null);
    const refreshToken = body && typeof body === "object" ? (body as Record<string, unknown>).refreshToken : undefined;
    if (typeof refreshToken !== "string" || !refreshToken) {
      return NextResponse.json({ message: "refreshToken is required" }, { status: 400 });
    }

    await revokeMobileSession(refreshToken);
    return new NextResponse(null, { status: 204 });
  } catch {
    return NextResponse.json({ message: "Something went wrong" }, { status: 500 });
  }
}

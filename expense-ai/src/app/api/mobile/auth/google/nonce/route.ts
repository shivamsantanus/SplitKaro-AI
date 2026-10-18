import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/http";
import { issueGoogleNonce } from "@/lib/mobile-auth-service";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Public by design: the app needs a nonce before it can sign in. POST so no cache keeps one.
export async function POST(req: Request) {
  try {
    if (await isRateLimited(`mobile-google-nonce:${getClientIp(req)}`, 30, 60)) {
      return NextResponse.json({ message: "Too many attempts, try again shortly" }, { status: 429 });
    }

    return NextResponse.json(issueGoogleNonce(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse("POST /api/mobile/auth/google/nonce", error);
  }
}

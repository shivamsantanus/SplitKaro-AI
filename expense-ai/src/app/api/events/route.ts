import { NextResponse, type NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { getStreamAuth } from "@/lib/session";
import { createRealtimeStream, reconnectLaterStream, type RealtimeRevalidation } from "@/lib/realtime";
import { isMobileSessionActive } from "@/lib/mobile-auth-service";
import { findUserByEmailWithSelect, isDeletedAccountEmail } from "@/lib/users";
import { RequestError, errorResponse, logRouteError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function eventStreamResponse(stream: ReadableStream<Uint8Array>) {
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

function buildRevalidation(userId: string, mobileSessionId: string | null) {
  return async (): Promise<RealtimeRevalidation> => {
    const [user, sessionActive] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { isPlaceholder: true, email: true } }),
      mobileSessionId ? isMobileSessionActive(mobileSessionId, userId) : Promise.resolve(true),
    ]);
    // A deleted user (row gone, or kept anonymised), or one turned into a placeholder, can no longer own this stream.
    if (!user || user.isPlaceholder || isDeletedAccountEmail(user.email)) return "gone";
    if (!sessionActive) return "revoked";
    return null;
  };
}

export async function GET(req: NextRequest) {
  try {
    const auth = await getStreamAuth(req);

    if (!auth?.session.user?.email || auth.expiresAtMs <= Date.now()) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(auth.session.user.email, {
      id: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const revalidate = buildRevalidation(user.id, auth.mobileSessionId);
    // A revoked session's access token stays valid for REST until exp, but must not open new streams.
    if ((await revalidate()) !== null) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const stream = await createRealtimeStream(user.id, req.signal, {
      expiresAtMs: auth.expiresAtMs,
      revalidate,
    });

    return eventStreamResponse(stream);
  } catch (error) {
    if (error instanceof RequestError) return errorResponse("Events stream error:", error);
    // EventSource never retries after a non-200, so a transient failure (DB down, pool full)
    // answers 200 with a backed-off retry hint; only real auth verdicts above get a 401.
    logRouteError("Events stream error:", error);
    return eventStreamResponse(reconnectLaterStream());
  }
}

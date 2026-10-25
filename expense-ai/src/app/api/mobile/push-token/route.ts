import { NextResponse, type NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { getStreamAuth } from "@/lib/session";
import { isMobileSessionActive } from "@/lib/mobile-auth-service";
import { isPushLocale } from "@/lib/push-service";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";

export const runtime = "nodejs";

const PUSH_TOKEN = /^Expo(nent)?PushToken\[[^\]\s]{1,200}\]$/;
const PLATFORMS = new Set(["android", "ios"]);

function isPrismaError(error: unknown, code: string) {
  return (
    error instanceof Error &&
    error.name === "PrismaClientKnownRequestError" &&
    (error as { code?: unknown }).code === code
  );
}

// A push token belongs to one app install, so only a bearer token carrying its MobileSession id may
// register one: the row is tied to that session and goes away with it.
async function mobileCaller(req: NextRequest) {
  const auth = await getStreamAuth(req);
  const userId = auth?.session.user?.id;
  if (!auth || !userId || auth.expiresAtMs <= Date.now()) {
    return { error: NextResponse.json({ message: "Unauthorized" }, { status: 401 }) } as const;
  }
  if (!auth.mobileSessionId) {
    return { error: NextResponse.json({ message: "Push notifications need the app's sign-in" }, { status: 403 }) } as const;
  }
  if (!(await isMobileSessionActive(auth.mobileSessionId, userId))) {
    return { error: NextResponse.json({ message: "Unauthorized" }, { status: 401 }) } as const;
  }
  return { userId, mobileSessionId: auth.mobileSessionId } as const;
}

async function saveToken(userId: string, mobileSessionId: string, token: string, platform: string, locale: string) {
  await prisma.$transaction(async (tx) => {
    // The same phone signed in as someone else, or this install got a new token: one row per token
    // and per session, so neither keeps pushing to the old pairing.
    await tx.deviceToken.deleteMany({
      where: {
        OR: [
          { token, mobileSessionId: { not: mobileSessionId } },
          { mobileSessionId, token: { not: token } },
        ],
      },
    });
    await tx.deviceToken.upsert({
      where: { token },
      create: { token, platform, locale, userId, mobileSessionId },
      update: { platform, locale, userId },
    });
  });
}

// Registers this install's Expo push token, or updates its language. Safe to repeat.
export async function PUT(req: NextRequest) {
  try {
    const caller = await mobileCaller(req);
    if ("error" in caller) return caller.error;

    const body = await readJsonObject(req);
    if (!body) return invalidBody();
    const { token, platform, locale } = body;
    if (typeof token !== "string" || !PUSH_TOKEN.test(token)) {
      return NextResponse.json({ message: "Invalid push token" }, { status: 400 });
    }
    if (typeof platform !== "string" || !PLATFORMS.has(platform)) {
      return NextResponse.json({ message: "Invalid platform" }, { status: 400 });
    }
    if (!isPushLocale(locale)) {
      return NextResponse.json({ message: "Invalid language" }, { status: 400 });
    }

    try {
      await saveToken(caller.userId, caller.mobileSessionId, token, platform, locale);
    } catch (error) {
      // Two registrations of the same token or session raced past each other's delete: the retry sees the winner's row.
      if (!isPrismaError(error, "P2002")) throw error;
      await saveToken(caller.userId, caller.mobileSessionId, token, platform, locale);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    // The session can be deleted (logout elsewhere) between the check and the insert.
    if (isPrismaError(error, "P2003")) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    return errorResponse("Push token register error:", error);
  }
}

// Stops pushes to this install. With no body it removes the token tied to the calling session.
export async function DELETE(req: NextRequest) {
  try {
    const caller = await mobileCaller(req);
    if ("error" in caller) return caller.error;

    const body = (await readJsonObject(req)) ?? {};
    const { token } = body;
    if (token !== undefined && typeof token !== "string") return invalidBody();

    await prisma.deviceToken.deleteMany({
      where: token ? { token, userId: caller.userId } : { mobileSessionId: caller.mobileSessionId },
    });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse("Push token unregister error:", error);
  }
}

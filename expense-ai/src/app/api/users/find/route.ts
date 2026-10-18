import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { errorResponse } from "@/lib/http";
import { isRateLimited } from "@/lib/rate-limit";
import { findUserByEmailWithSelect, normalizeEmail } from "@/lib/users";

const MAX_EMAIL_LENGTH = 254;
const LOOKUPS_PER_MINUTE = 20;

export async function GET(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const email = normalizeEmail(searchParams.get("email") ?? "");

    if (!email) {
      return NextResponse.json({ message: "Email is required" }, { status: 400 });
    }
    if (email.length > MAX_EMAIL_LENGTH || !email.includes("@")) {
      return NextResponse.json({ message: "Enter a valid email address" }, { status: 400 });
    }
    if (email === normalizeEmail(session.user.email)) {
      return NextResponse.json({ message: "You can't add yourself" }, { status: 400 });
    }

    const caller = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!caller) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Every lookup counts, found or not: the throttle is what stops address probing.
    if (await isRateLimited(`users-find:${caller.id}`, LOOKUPS_PER_MINUTE, 60)) {
      return NextResponse.json({ message: "Too many lookups, try again shortly" }, { status: 429 });
    }

    const user = await findUserByEmailWithSelect(email, { id: true, name: true });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }
    // A legacy mixed-case row can still be the caller's own.
    if (user.id === caller.id) {
      return NextResponse.json({ message: "You can't add yourself" }, { status: 400 });
    }

    return NextResponse.json(user);
  } catch (error) {
    return errorResponse("User find error", error);
  }
}

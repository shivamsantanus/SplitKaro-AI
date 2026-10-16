import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { revokeAllMobileSessions } from "@/lib/mobile-auth-service";
import { findUserByEmailWithSelect } from "@/lib/users";

export const runtime = "nodejs";

// Signs the user out of every app install. Already-issued access tokens stay
// valid until they expire (at most 15 minutes).
export async function DELETE() {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const revoked = await revokeAllMobileSessions(user.id);
    return NextResponse.json({ revoked });
  } catch {
    return NextResponse.json({ message: "Something went wrong" }, { status: 500 });
  }
}

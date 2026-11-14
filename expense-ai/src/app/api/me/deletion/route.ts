import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { errorResponse } from "@/lib/http";
import { findUserByEmailWithSelect } from "@/lib/users";
import { isRateLimited } from "@/lib/rate-limit";
import { checkAccountDeletion } from "@/lib/account-deletion-service";

const CHECKS_PER_10_MIN = 30;

// Whether DELETE /api/me would be refused for open balances, without deleting or writing anything.
export async function GET() {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Each check reads every ledger the user is in, so repeats are bounded.
    if (await isRateLimited(`account-check:${user.id}`, CHECKS_PER_10_MIN, 600)) {
      return NextResponse.json({ message: "Too many attempts, try again in a few minutes" }, { status: 429 });
    }

    return NextResponse.json(await checkAccountDeletion(user.id));
  } catch (error) {
    return errorResponse("Account deletion check error", error);
  }
}

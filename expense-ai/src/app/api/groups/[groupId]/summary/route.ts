import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { findUserByEmailWithSelect } from "@/lib/users";
import { errorResponse } from "@/lib/http";
import { getGroupDetail, toGroupSummary } from "@/lib/group-detail-service";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const { groupId } = await params;
    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const detail = await getGroupDetail(groupId, {
      id: user.id,
      name: session.user.name,
      email: session.user.email,
    });
    return NextResponse.json(toGroupSummary(detail, user.id));
  } catch (error) {
    return errorResponse("Group summary error", error);
  }
}

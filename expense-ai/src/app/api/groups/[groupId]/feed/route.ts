import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { findUserByEmailWithSelect } from "@/lib/users";
import { errorResponse } from "@/lib/http";
import { getGroupDetail, parseFeedQuery, toGroupFeedPage } from "@/lib/group-detail-service";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const { limit, cursor } = parseFeedQuery(new URL(req.url).searchParams);
    const { groupId } = await params;
    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const detail = await getGroupDetail(groupId, {
      id: user.id,
      name: session.user.name,
      email: session.user.email,
    });
    return NextResponse.json(toGroupFeedPage(detail, limit, cursor));
  } catch (error) {
    return errorResponse("Group feed error", error);
  }
}

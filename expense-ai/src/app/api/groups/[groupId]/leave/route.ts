import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { GROUP_TX_OPTIONS, assertCanExitGroup, lockGroupForUpdate } from "@/lib/group-ledger";
import { publishUserEvent } from "@/lib/realtime";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { RequestError, errorResponse } from "@/lib/http";

const NOT_A_MEMBER = "You are not a member of this group";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Every guard is re-read under the group lock, so two concurrent leaves can't both pass
    // the last-member / last-admin checks, and a racing expense can't add a share after the check.
    await prisma.$transaction(async (tx) => {
      const group = await lockGroupForUpdate(tx, groupId);
      if (!group) throw new RequestError(NOT_A_MEMBER, 404);

      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: user.id } },
        select: { role: true },
      });
      if (!membership) throw new RequestError(NOT_A_MEMBER, 404);

      await assertCanExitGroup(tx, groupId, user.id, group.simplifyDebts, "leave");

      // Guests can't sign in or administer, so a group must keep a real member and a real admin.
      const [memberCount, adminCount] = await Promise.all([
        tx.groupMember.count({ where: { groupId, user: { isPlaceholder: false } } }),
        tx.groupMember.count({ where: { groupId, role: "ADMIN", user: { isPlaceholder: false } } }),
      ]);

      if (memberCount <= 1) {
        throw new RequestError("You are the last member. Delete the group instead of leaving it.");
      }

      if (membership.role === "ADMIN" && adminCount <= 1) {
        throw new RequestError("Promote another member to admin before leaving the group.");
      }

      const { count } = await tx.groupMember.deleteMany({ where: { groupId, userId: user.id } });
      if (count === 0) throw new RequestError(NOT_A_MEMBER, 404);

      await tx.activity.create({
        data: {
          type: "MEMBER_LEFT",
          message: `${displayName(user)} left the group`,
          groupId,
          userId: user.id,
        },
      });
    }, GROUP_TX_OPTIONS);

    // Invalidates before publishing, so clients refetching on the event get fresh data; the leaver
    // is no longer read as a member, so their keys are cleared by id.
    await notifyGroupChanged(groupId, "MEMBER_LEFT", { departedUserIds: [user.id] });
    await publishUserEvent(user.id, "MEMBER_LEFT", { groupId });

    return NextResponse.json({ message: "You left the group successfully" });
  } catch (error) {
    return errorResponse("Leave group error:", error);
  }
}

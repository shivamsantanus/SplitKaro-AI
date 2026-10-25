import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";
import { GROUP_TX_OPTIONS, assertCanExitGroup, lockGroupForUpdate } from "@/lib/group-ledger";
import { publishUserEvent } from "@/lib/realtime";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { pushMemberRemoved } from "@/lib/push-service";
import { displayName, emailMatches } from "@/lib/users";
import { RequestError, errorResponse, invalidBody, readJsonObject } from "@/lib/http";

const MEMBER_NOT_FOUND = "Member not found";

// Locks the group row, then re-reads both memberships through tx so every guard below sees
// the state the write will commit against. A missing group reads as "not an admin".
async function lockedContext(
  tx: Prisma.TransactionClient,
  groupId: string,
  requesterId: string,
  memberId: string,
  notAdminMessage: string
) {
  const group = await lockGroupForUpdate(tx, groupId);
  if (!group) throw new RequestError(notAdminMessage, 403);

  const [requesterMembership, targetMembership] = await Promise.all([
    tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: requesterId } },
      select: { role: true },
    }),
    tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: memberId } },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            isPlaceholder: true,
          },
        },
      },
    }),
  ]);

  if (requesterMembership?.role !== "ADMIN") throw new RequestError(notAdminMessage, 403);
  if (!targetMembership) throw new RequestError(MEMBER_NOT_FOUND, 404);

  return { group, targetMembership };
}

// Guests can't sign in, so only real users count toward "at least one admin".
function countRealAdmins(tx: Prisma.TransactionClient, groupId: string) {
  return tx.groupMember.count({ where: { groupId, role: "ADMIN", user: { isPlaceholder: false } } });
}

function findRequester(email: string) {
  return prisma.user.findFirst({
    where: emailMatches(email),
    select: { id: true, name: true },
  });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ groupId: string; memberId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) {
      return invalidBody();
    }

    const { groupId, memberId } = await params;
    const { role } = body;

    if (role !== "ADMIN" && role !== "MEMBER") {
      return NextResponse.json({ message: "Invalid role" }, { status: 400 });
    }

    const requester = await findRequester(session.user.email);
    if (!requester) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const { membership, changed } = await prisma.$transaction(async (tx) => {
      const { targetMembership } = await lockedContext(
        tx,
        groupId,
        requester.id,
        memberId,
        "Only admins can change member roles"
      );

      // Checked before the no-op so a legacy guest admin isn't confirmed as ADMIN either.
      if (role === "ADMIN" && targetMembership.user.isPlaceholder) {
        throw new RequestError("Guests can't be made admins");
      }

      if (targetMembership.role === role) {
        return { membership: targetMembership, changed: false };
      }

      if (
        targetMembership.role === "ADMIN" &&
        role === "MEMBER" &&
        !targetMembership.user.isPlaceholder &&
        (await countRealAdmins(tx, groupId)) <= 1
      ) {
        throw new RequestError("The group must have at least one admin.");
      }

      const { count } = await tx.groupMember.updateMany({
        where: { groupId, userId: memberId },
        data: { role },
      });
      if (count === 0) throw new RequestError(MEMBER_NOT_FOUND, 404);

      await tx.activity.create({
        data: {
          type: "MEMBER_ROLE_UPDATED",
          message: `${displayName(requester)} made ${displayName(targetMembership.user)} ${role.toLowerCase()}`,
          groupId,
          userId: requester.id,
          metadata: { memberId, role },
        },
      });

      const { id, createdAt, userId } = targetMembership;
      return { membership: { id, role, createdAt, groupId, userId }, changed: true };
    }, GROUP_TX_OPTIONS);

    if (changed) {
      await notifyGroupChanged(groupId, "MEMBER_ROLE_UPDATED");
      await publishUserEvent(memberId, "MEMBER_ROLE_UPDATED", { groupId });
    }

    return NextResponse.json(membership);
  } catch (error) {
    return errorResponse("Update member role error:", error);
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ groupId: string; memberId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { groupId, memberId } = await params;

    const requester = await findRequester(session.user.email);
    if (!requester) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    await prisma.$transaction(async (tx) => {
      const { group, targetMembership } = await lockedContext(
        tx,
        groupId,
        requester.id,
        memberId,
        "Only admins can remove members"
      );

      // Requester and target are distinct members past this point, so the group keeps at least one.
      if (targetMembership.userId === requester.id) {
        throw new RequestError("Use the leave action to remove yourself from the group.");
      }

      await assertCanExitGroup(tx, groupId, memberId, group.simplifyDebts, "remove");

      if (
        targetMembership.role === "ADMIN" &&
        !targetMembership.user.isPlaceholder &&
        (await countRealAdmins(tx, groupId)) <= 1
      ) {
        throw new RequestError("Promote another member to admin before removing this admin.");
      }

      const { count } = await tx.groupMember.deleteMany({ where: { groupId, userId: memberId } });
      if (count === 0) throw new RequestError(MEMBER_NOT_FOUND, 404);

      await tx.activity.create({
        data: {
          type: "MEMBER_REMOVED",
          message: `${displayName(requester)} removed ${displayName(targetMembership.user)} from the group`,
          groupId,
          userId: requester.id,
          metadata: { memberId },
        },
      });
    }, GROUP_TX_OPTIONS);

    // The removed member is no longer read as a member, so their keys are cleared by id.
    await notifyGroupChanged(groupId, "MEMBER_REMOVED", { departedUserIds: [memberId] });
    await publishUserEvent(memberId, "MEMBER_REMOVED", { groupId });
    pushMemberRemoved(requester.id, groupId, memberId);

    return NextResponse.json({ message: "Member removed successfully" });
  } catch (error) {
    return errorResponse("Remove member error:", error);
  }
}

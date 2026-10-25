import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { publishUserEvent } from "@/lib/realtime";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { getGroupDetail } from "@/lib/group-detail-service";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { pushGroupDeleted } from "@/lib/push-service";
import { RequestError, errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import {
  GROUP_TX_OPTIONS,
  assertNoFormerMemberResidue,
  groupUnsettledError,
  isGroupSettled,
  loadGroupLedger,
  lockGroupForUpdate,
} from "@/lib/group-ledger";
import { LIMITS, cleanText, parseOptionalBoolean } from "@/lib/validation";

const GROUP_NOT_FOUND = "Group not found";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json(
        { message: "Unauthorized" },
        { status: 401 }
      );
    }

    // Await params in Next.js 15+ / 16
    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const detail = await getGroupDetail(groupId, {
      id: user.id,
      name: session.user.name,
      email: session.user.email,
    });
    return NextResponse.json(detail);
  } catch (error) {
    return errorResponse("Group fetch error", error);
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const { participantIds, realMemberIds, groupName } = await prisma.$transaction(async (tx) => {
      // Non-members get the same 404 as a missing group, so the answer reveals nothing.
      const locked = await lockGroupForUpdate(tx, groupId);
      if (!locked) throw new RequestError(GROUP_NOT_FOUND, 404);

      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: user.id } },
        select: { role: true },
      });
      if (!membership) throw new RequestError(GROUP_NOT_FOUND, 404);
      if (membership.role !== "ADMIN") {
        throw new RequestError("Only group admins can delete this group", 403);
      }

      const ledger = await loadGroupLedger(tx, groupId);
      if (!isGroupSettled(ledger)) throw groupUnsettledError();

      const groupMembers = await tx.groupMember.findMany({
        where: { groupId },
        select: { userId: true, user: { select: { isPlaceholder: true } } },
      });
      const { name: groupName } = await tx.group.findUniqueOrThrow({ where: { id: groupId }, select: { name: true } });

      // Guests cascade with the group; one still referenced outside it (legacy rows) is detached
      // instead, so the RESTRICT foreign keys keep that outside history intact.
      const outside = { OR: [{ groupId: null }, { groupId: { not: groupId } }] };
      const detached = await tx.user.findMany({
        where: {
          placeholderGroupId: groupId,
          OR: [
            { expensesPaid: { some: outside } },
            { expenseSplits: { some: { expense: outside } } },
            { settlementsSent: { some: outside } },
            { settlementsReceived: { some: outside } },
            { memberships: { some: { groupId: { not: groupId } } } },
          ],
        },
        select: { id: true },
      });
      if (detached.length > 0) {
        await tx.user.updateMany({
          where: { id: { in: detached.map((guest) => guest.id) } },
          data: { placeholderGroupId: null },
        });
      }

      // ExpenseSplit/Settlement user FKs are RESTRICT and guest users cascade from Group, so relying on cascade order breaks.
      await tx.expense.deleteMany({ where: { groupId } });
      await tx.settlement.deleteMany({ where: { groupId } });
      const { count } = await tx.group.deleteMany({ where: { id: groupId } });
      if (count === 0) throw new RequestError(GROUP_NOT_FOUND, 404);

      return {
        participantIds: Array.from(new Set([...ledger.participantIds, ...groupMembers.map((member) => member.userId)])),
        realMemberIds: groupMembers.filter((member) => !member.user.isPlaceholder).map((member) => member.userId),
        groupName,
      };
    }, GROUP_TX_OPTIONS);

    // After the commit, with ids captured before the cascade, so a racing read can't re-cache the group.
    await notifyGroupChanged(groupId, "GROUP_DELETED", { departedUserIds: participantIds });
    await Promise.all(realMemberIds.map((memberId) => publishUserEvent(memberId, "GROUP_DELETED", { groupId })));
    pushGroupDeleted(user.id, groupName, realMemberIds);
    return NextResponse.json({ message: "Group deleted successfully" }, { status: 200 });
  } catch (error) {
    return errorResponse("Delete group error", error);
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const rawName = body.name ?? undefined;
    if (rawName !== undefined && typeof rawName !== "string") throw new RequestError("Group name must be text");
    const isArchived = parseOptionalBoolean(body.isArchived, "isArchived");
    const simplifyDebts = parseOptionalBoolean(body.simplifyDebts, "simplifyDebts");

    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const actorName = displayName(user);

    const { group: updatedGroup, changed } = await prisma.$transaction(async (tx) => {
      const locked = await lockGroupForUpdate(tx, groupId);
      if (!locked) throw new RequestError(GROUP_NOT_FOUND, 404);

      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: user.id } },
        select: { role: true },
      });
      if (!membership) throw new RequestError(GROUP_NOT_FOUND, 404);
      if (membership.role !== "ADMIN") {
        throw new RequestError("Only group admins can edit this group", 403);
      }

      const group = await tx.group.findUnique({ where: { id: groupId } });
      if (!group) throw new RequestError(GROUP_NOT_FOUND, 404);

      // The settings form resends the stored name with every toggle; a name saved before the 100-character
      // cap and whitespace collapsing is unchanged, not a rename. A blank (or invisible-only) name means
      // "no rename", so a group can never be renamed to "".
      const newName =
        rawName === undefined || rawName.trim() === group.name.trim()
          ? undefined
          : cleanText(rawName, { field: "Group name", max: LIMITS.NAME_MAX });

      const updateData: { name?: string; isArchived?: boolean; simplifyDebts?: boolean } = {};
      if (newName !== undefined && newName !== group.name) updateData.name = newName;
      if (isArchived !== undefined && isArchived !== group.isArchived) updateData.isArchived = isArchived;
      if (simplifyDebts !== undefined && simplifyDebts !== group.simplifyDebts) updateData.simplifyDebts = simplifyDebts;

      // Same-value toggles and an empty body are a 200 no-op: nothing written, nothing published.
      if (Object.keys(updateData).length === 0) return { group, changed: false };

      if (updateData.simplifyDebts === false) {
        await assertNoFormerMemberResidue(tx, groupId);
      }

      const updated = await tx.group.update({
        where: { id: groupId },
        data: updateData,
      });

      if (updateData.name !== undefined) {
        await tx.activity.create({
          data: {
            type: "GROUP_RENAMED",
            message: `${actorName} renamed the group to "${updateData.name}"`,
            groupId,
            userId: user.id,
            metadata: { oldName: group.name, newName: updateData.name },
          },
        });
      }

      if (updateData.isArchived !== undefined) {
        await tx.activity.create({
          data: {
            type: updateData.isArchived ? "GROUP_ARCHIVED" : "GROUP_UNARCHIVED",
            message: `${actorName} ${updateData.isArchived ? "archived" : "unarchived"} the group "${updated.name}"`,
            groupId,
            userId: user.id,
          },
        });
      }

      if (updateData.simplifyDebts !== undefined) {
        await tx.activity.create({
          data: {
            type: "GROUP_SIMPLIFICATION_UPDATED",
            message: `${actorName} ${updateData.simplifyDebts ? "enabled" : "disabled"} simplified debt view in "${updated.name}"`,
            groupId,
            userId: user.id,
            metadata: { simplifyDebts: updateData.simplifyDebts },
          },
        });
      }

      return { group: updated, changed: true };
    }, GROUP_TX_OPTIONS);

    if (changed) await notifyGroupChanged(groupId, "GROUP_UPDATED");

    return NextResponse.json(updatedGroup, { status: 200 });
  } catch (error) {
    return errorResponse("Update group error", error);
  }
}

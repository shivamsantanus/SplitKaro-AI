import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { publishGroupEvent } from "@/lib/realtime";
import { invalidateGroupCaches } from "@/lib/cache-invalidation";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { errorResponse, invalidBody, readJsonObject, RequestError } from "@/lib/http";

const MAX_NAME_LENGTH = 60;
const MAX_GUESTS_PER_REQUEST = 25;
const ARCHIVED_MESSAGE = "Cannot add members to an archived group";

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
    const body = await readJsonObject(req);
    if (!body) {
      return invalidBody();
    }

    // Accept a single `name` or a batch of `names` — both normalized to a list.
    const rawNames: unknown[] = Array.isArray(body.names)
      ? body.names
      : body.name !== undefined
        ? [body.name]
        : [];
    const names = rawNames
      .map((value) => (typeof value === "string" ? value.trim() : ""))
      .filter(Boolean);

    if (names.length === 0) {
      return NextResponse.json({ message: "At least one name is required" }, { status: 400 });
    }

    if (names.length > MAX_GUESTS_PER_REQUEST) {
      return NextResponse.json(
        { message: `You can add at most ${MAX_GUESTS_PER_REQUEST} guests at once` },
        { status: 400 }
      );
    }

    if (names.some((name) => name.length > MAX_NAME_LENGTH)) {
      return NextResponse.json(
        { message: `Each name must be ${MAX_NAME_LENGTH} characters or fewer` },
        { status: 400 }
      );
    }

    const currentUser = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
      memberships: {
        where: { groupId },
        select: { role: true },
      },
    });

    if (!currentUser) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Only admins may add guests (placeholder members).
    if (currentUser.memberships[0]?.role !== "ADMIN") {
      return NextResponse.json(
        { message: "Only admins can add guest members" },
        { status: 403 }
      );
    }

    const group = await prisma.group.findUnique({
      where: { id: groupId },
      select: { id: true, isArchived: true },
    });

    if (!group) {
      return NextResponse.json({ message: "Group not found" }, { status: 404 });
    }

    if (group.isArchived) {
      return NextResponse.json(
        { message: ARCHIVED_MESSAGE },
        { status: 400 }
      );
    }

    // IDs are generated here rather than by the DB default so the whole batch can
    // go through createMany — a per-name create loop costs 2N round-trips and blows
    // the 5s interactive-transaction timeout well before MAX_GUESTS_PER_REQUEST.
    const rows = names.map((name) => ({
      userId: randomUUID(),
      memberId: randomUUID(),
      name,
    }));

    const members = await prisma.$transaction(
      async (tx) => {
        // Re-checks the archive flag under a row lock, so an archive committed after the
        // check above can't let the add through.
        const open = await tx.group.updateMany({
          where: { id: groupId, isArchived: false },
          data: { updatedAt: new Date() },
        });
        if (open.count === 0) {
          throw new RequestError(ARCHIVED_MESSAGE);
        }

        await tx.user.createMany({
          data: rows.map((row) => ({
            id: row.userId,
            name: row.name,
            email: `placeholder+${row.userId}@splitkaro.local`,
            isPlaceholder: true,
            placeholderGroupId: groupId,
          })),
        });

        await tx.groupMember.createMany({
          data: rows.map((row) => ({
            id: row.memberId,
            groupId,
            userId: row.userId,
            role: "MEMBER",
          })),
        });

        await tx.activity.create({
          data: {
            type: "MEMBER_ADDED",
            message:
              names.length === 1
                ? `${displayName(currentUser)} added guest ${names[0]}`
                : `${displayName(currentUser)} added ${names.length} guests: ${names.join(", ")}`,
            groupId,
            userId: currentUser.id,
            metadata: { placeholderNames: names },
          },
        });

        const created = await tx.groupMember.findMany({
          where: { id: { in: rows.map((row) => row.memberId) } },
          select: {
            id: true,
            role: true,
            createdAt: true,
            groupId: true,
            userId: true,
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                upiId: true,
                isPlaceholder: true,
              },
            },
          },
        });

        // createMany stamps every row with the same createdAt, so restore the
        // submitted order instead of relying on the findMany result order.
        const byId = new Map(created.map((member) => [member.id, member]));
        return rows
          .map((row) => byId.get(row.memberId))
          .filter((member): member is NonNullable<typeof member> => Boolean(member));
      },
      { maxWait: 10000, timeout: 20000 }
    );

    // No publishUserEvent / invalidateUserCaches for the placeholder: it has no
    // SSE channel and no personal caches. Real members refresh via the group event.
    await invalidateGroupCaches(groupId);
    await publishGroupEvent(groupId, "MEMBER_ADDED");

    return NextResponse.json({ members, addedCount: members.length }, { status: 201 });
  } catch (error) {
    return errorResponse("Add placeholder member error:", error);
  }
}

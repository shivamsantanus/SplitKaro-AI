import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { publishGroupEvent, publishUserEvent } from "@/lib/realtime";
import { invalidateGroupCaches } from "@/lib/cache-invalidation";
import { displayName, emailMatches, findUserByEmailWithSelect, normalizeEmail } from "@/lib/users";
import { errorResponse, invalidBody, readJsonObject, RequestError } from "@/lib/http";
import { isRateLimited } from "@/lib/rate-limit";

const MAX_EMAILS_PER_REQUEST = 25;
const ADD_LIMIT_PER_HOUR = 30;
const ARCHIVED_MESSAGE = "Cannot add members to an archived group";

export async function POST(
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

    const body = await readJsonObject(req);
    if (!body) {
      return invalidBody();
    }

    const { email, emails } = body;
    const { groupId } = await params;

    const requestedEmails = Array.from(
      new Set(
        [
          ...(Array.isArray(emails) ? emails : []),
          ...(email ? [email] : []),
        ]
          .map((value) => (typeof value === "string" ? normalizeEmail(value) : ""))
          .filter(Boolean)
      )
    );

    if (requestedEmails.length === 0) {
      return NextResponse.json(
        { message: "At least one email is required" },
        { status: 400 }
      );
    }

    if (requestedEmails.length > MAX_EMAILS_PER_REQUEST) {
      return NextResponse.json(
        { message: `You can add at most ${MAX_EMAILS_PER_REQUEST} people at once` },
        { status: 400 }
      );
    }

    const currentUser = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!currentUser) {
      return NextResponse.json(
        { message: "User not found" },
        { status: 404 }
      );
    }

    const membership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: currentUser.id } },
      select: { group: { select: { isArchived: true } } },
    });

    if (!membership) {
      return NextResponse.json(
        { message: "You are not authorized to add members to this group" },
        { status: 403 }
      );
    }

    if (membership.group.isArchived) {
      return NextResponse.json({ message: ARCHIVED_MESSAGE }, { status: 400 });
    }

    // Counted before the lookup so failed (unknown-email) attempts count too: the lookup is
    // an account-enumeration oracle and an add unlocks contact details.
    if (await isRateLimited(`add-member:${currentUser.id}`, ADD_LIMIT_PER_HOUR, 3600)) {
      return NextResponse.json(
        { message: "Too many add requests. Please try again later." },
        { status: 429 }
      );
    }

    // Placeholder ("guest") users are group-scoped and must never be resolvable
    // by email into another group.
    const matchedUsers = await prisma.user.findMany({
      where: {
        isPlaceholder: false,
        OR: requestedEmails.map((requestedEmail) => emailMatches(requestedEmail)),
      },
      select: {
        id: true,
        name: true,
        email: true,
      },
    });

    // An address can also have a legacy mixed-case row; add one account per address,
    // preferring the exact lowercase row as sign-in does.
    const userByEmail = new Map<string, (typeof matchedUsers)[number]>();
    for (const user of matchedUsers) {
      const key = normalizeEmail(user.email);
      if (!userByEmail.has(key) || user.email === key) {
        userByEmail.set(key, user);
      }
    }
    const targetUsers = Array.from(userByEmail.values());
    const missingEmails = requestedEmails.filter((requestedEmail) => !userByEmail.has(requestedEmail));

    // Only the caller's own inputs are echoed, and never inside `message`.
    if (missingEmails.length > 0) {
      return NextResponse.json(
        {
          message:
            requestedEmails.length === 1
              ? "This person hasn't signed up yet"
              : "Some of these people haven't signed up yet",
          emails: missingEmails,
        },
        { status: 404 }
      );
    }

    const existingMemberships = await prisma.groupMember.findMany({
      where: {
        groupId,
        userId: {
          in: targetUsers.map((user) => user.id),
        },
      },
      select: {
        userId: true,
      },
    });

    const existingMemberIds = new Set(existingMemberships.map((member) => member.userId));

    if (existingMemberIds.size > 0) {
      const alreadyMemberEmails = new Set(
        targetUsers
          .filter((user) => existingMemberIds.has(user.id))
          .map((user) => normalizeEmail(user.email))
      );
      return NextResponse.json(
        {
          message:
            requestedEmails.length === 1
              ? "This person is already in this group"
              : "Some of these people are already in this group",
          emails: requestedEmails.filter((requestedEmail) => alreadyMemberEmails.has(requestedEmail)),
        },
        { status: 400 }
      );
    }

    const newMembers = await prisma.$transaction(async (tx) => {
      // Re-checks the archive flag under a row lock, so an archive committed after the
      // check above can't let the add through.
      const open = await tx.group.updateMany({
        where: { id: groupId, isArchived: false },
        data: { updatedAt: new Date() },
      });
      if (open.count === 0) {
        throw new RequestError(ARCHIVED_MESSAGE);
      }

      const members = await Promise.all(
        targetUsers.map((targetUser) =>
          tx.groupMember.create({
            data: {
              groupId,
              userId: targetUser.id,
            },
          })
        )
      );

      await tx.activity.create({
        data: {
          type: "MEMBER_ADDED",
          message: `${displayName(currentUser)} added ${targetUsers.map(displayName).join(", ")}`,
          groupId,
          userId: currentUser.id,
          metadata: {
            addedUserIds: targetUsers.map((user) => user.id),
            addedUserNames: targetUsers.map((user) => user.name ?? null),
          },
        }
      });

      return members;
    });

    await invalidateGroupCaches(groupId);
    await Promise.all([
      ...targetUsers.map((targetUser) => publishUserEvent(targetUser.id, "MEMBER_ADDED", { groupId })),
      publishGroupEvent(groupId, "MEMBER_ADDED"),
    ]);

    return NextResponse.json(
      {
        addedCount: newMembers.length,
        members: newMembers,
      },
      { status: 201 }
    );
  } catch (error) {
    // A concurrent add of the same person loses on the (groupId, userId) unique index.
    if ((error as { code?: unknown } | null)?.code === "P2002") {
      return NextResponse.json({ message: "Some of these people are already in this group" }, { status: 400 });
    }
    return errorResponse("Add member error:", error);
  }
}

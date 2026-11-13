import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { publishUserEvent } from "@/lib/realtime";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { pushMembersAdded } from "@/lib/push-service";
import { displayName, emailMatches, findUserByEmailWithSelect, lockUsersForWrite, normalizeEmail } from "@/lib/users";
import { errorResponse, invalidBody, readJsonObject, RequestError } from "@/lib/http";
import { isRateLimited } from "@/lib/rate-limit";
import { beginIdempotent } from "@/lib/idempotency";
import { GROUP_TX_OPTIONS, lockGroupForUpdate } from "@/lib/group-ledger";

const MAX_EMAILS_PER_REQUEST = 25;
const ADD_LIMIT_PER_HOUR = 30;
const ARCHIVED_MESSAGE = "Cannot add members to an archived group";
const NOT_AUTHORIZED_MESSAGE = "You are not authorized to add members to this group";
const GROUP_NOT_FOUND = "Group not found";
const ALREADY_MEMBERS_MESSAGE = "Some of these people are already in this group";
const NOT_SIGNED_UP_MESSAGE = "This person hasn't signed up yet";
const SOME_NOT_SIGNED_UP_MESSAGE = "Some of these people haven't signed up yet";

type AddResult =
  | { status: 201; body: { addedCount: number; members: unknown[] }; addedUserIds: string[] }
  | { status: number; body: Record<string, unknown>; addedUserIds?: undefined };

async function addMembers(
  groupId: string,
  currentUser: { id: string; name: string | null },
  requestedEmails: string[]
): Promise<AddResult> {
  const membership = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: currentUser.id } },
    select: { group: { select: { isArchived: true } } },
  });

  if (!membership) {
    // One answer for a missing group and one the caller isn't in, so group ids can't be probed;
    // "solo-transactions" is a public pseudo-group, so refusing it with 403 reveals nothing.
    return groupId === "solo-transactions"
      ? { status: 403, body: { message: NOT_AUTHORIZED_MESSAGE } }
      : { status: 404, body: { message: GROUP_NOT_FOUND } };
  }

  if (membership.group.isArchived) {
    return { status: 400, body: { message: ARCHIVED_MESSAGE } };
  }

  // Counted before the lookup so failed (unknown-email) attempts count too: the lookup is
  // an account-enumeration oracle and an add unlocks contact details.
  if (await isRateLimited(`add-member:${currentUser.id}`, ADD_LIMIT_PER_HOUR, 3600)) {
    return { status: 429, body: { message: "Too many add requests. Please try again later." } };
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
    return {
      status: 404,
      body: {
        message: requestedEmails.length === 1 ? NOT_SIGNED_UP_MESSAGE : SOME_NOT_SIGNED_UP_MESSAGE,
        emails: missingEmails,
      },
    };
  }

  const targetIds = targetUsers.map((user) => user.id);
  const existingMemberships = await prisma.groupMember.findMany({
    where: { groupId, userId: { in: targetIds } },
    select: { userId: true },
  });

  const existingMemberIds = new Set(existingMemberships.map((member) => member.userId));

  if (existingMemberIds.size > 0) {
    const alreadyMemberEmails = new Set(
      targetUsers
        .filter((user) => existingMemberIds.has(user.id))
        .map((user) => normalizeEmail(user.email))
    );
    return {
      status: 400,
      body: {
        message:
          requestedEmails.length === 1
            ? "This person is already in this group"
            : ALREADY_MEMBERS_MESSAGE,
        emails: requestedEmails.filter((requestedEmail) => alreadyMemberEmails.has(requestedEmail)),
      },
    };
  }

  const newMembers = await prisma.$transaction(async (tx) => {
    // The checks above ran unlocked; they are repeated under the group lock so an archive,
    // a delete or a removal of the caller committed in between can't let the add through.
    const group = await lockGroupForUpdate(tx, groupId);
    if (!group) throw new RequestError(GROUP_NOT_FOUND, 404);

    const [lockedMembership, lockedExisting] = await Promise.all([
      tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: currentUser.id } },
        select: { id: true },
      }),
      tx.groupMember.count({ where: { groupId, userId: { in: targetIds } } }),
    ]);
    if (!lockedMembership) throw new RequestError(GROUP_NOT_FOUND, 404);
    if (group.isArchived) throw new RequestError(ARCHIVED_MESSAGE);
    if (lockedExisting > 0) throw new RequestError(ALREADY_MEMBERS_MESSAGE);
    // An account deleted after the lookup above is gone, like an address nobody signed up with.
    if ((await lockUsersForWrite(tx, targetIds)).length > 0) {
      throw new RequestError(requestedEmails.length === 1 ? NOT_SIGNED_UP_MESSAGE : SOME_NOT_SIGNED_UP_MESSAGE, 404);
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
          addedUserIds: targetIds,
          addedUserNames: targetUsers.map((user) => user.name ?? null),
        },
      }
    });

    return members;
  }, GROUP_TX_OPTIONS);

  return { status: 201, body: { addedCount: newMembers.length, members: newMembers }, addedUserIds: targetIds };
}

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

    const idem = await beginIdempotent(req, currentUser.id, body);
    if (idem.kind === "respond") return idem.response;

    let result: AddResult;
    try {
      result = await addMembers(groupId, currentUser, requestedEmails);
    } catch (error) {
      if (idem.kind === "claimed") await idem.release();
      throw error;
    }

    // complete() stores only 2xx answers; any other status releases the key for a corrected retry.
    if (idem.kind === "claimed") await idem.complete(result.status, result.body);

    const { addedUserIds } = result;
    if (addedUserIds) {
      await notifyGroupChanged(groupId, "MEMBER_ADDED");
      await Promise.all(addedUserIds.map((userId) => publishUserEvent(userId, "MEMBER_ADDED", { groupId })));
      pushMembersAdded(currentUser.id, groupId, addedUserIds);
    }

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    // A concurrent add of the same person loses on the (groupId, userId) unique index.
    if ((error as { code?: unknown } | null)?.code === "P2002") {
      return NextResponse.json({ message: ALREADY_MEMBERS_MESSAGE }, { status: 400 });
    }
    return errorResponse("Add member error:", error);
  }
}

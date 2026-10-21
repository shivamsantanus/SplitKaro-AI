import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { errorResponse, invalidBody, readJsonObject, RequestError } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";
import { GROUP_TX_OPTIONS, lockGroupForUpdate } from "@/lib/group-ledger";
import { LIMITS, cleanText } from "@/lib/validation";

const MAX_GUESTS_PER_REQUEST = 25;
const ARCHIVED_MESSAGE = "Cannot add members to an archived group";
const ADMINS_ONLY_MESSAGE = "Only admins can add guest members";
const GROUP_NOT_FOUND = "Group not found";

// Accepts a single `name` or a batch of `names`; every entry must be a usable name, so a
// batch with a blank or non-text entry is rejected as a whole rather than silently trimmed.
function parseGuestNames(body: Record<string, unknown>): string[] {
  if (body.names !== undefined && body.names !== null && !Array.isArray(body.names)) {
    throw new RequestError("Names must be a list");
  }
  const rawNames: unknown[] = Array.isArray(body.names) ? body.names : body.name !== undefined ? [body.name] : [];

  if (rawNames.length === 0) {
    throw new RequestError("At least one name is required");
  }

  if (rawNames.length > MAX_GUESTS_PER_REQUEST) {
    throw new RequestError(`You can add at most ${MAX_GUESTS_PER_REQUEST} guests at once`);
  }

  return rawNames.map((value) => cleanText(value, { field: "Name", max: LIMITS.NAME_MAX, required: true }));
}

async function addGuests(groupId: string, currentUser: { id: string; name: string | null }, names: string[]) {
  const membership = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: currentUser.id } },
    select: { role: true },
  });

  // One answer for a missing group and one the caller isn't in, so group ids can't be probed.
  if (!membership) throw new RequestError(GROUP_NOT_FOUND, 404);

  // Only admins may add guests (placeholder members).
  if (membership.role !== "ADMIN") {
    throw new RequestError(ADMINS_ONLY_MESSAGE, 403);
  }

  // IDs are generated here rather than by the DB default so the whole batch can
  // go through createMany — a per-name create loop costs 2N round-trips and blows
  // the interactive-transaction timeout well before MAX_GUESTS_PER_REQUEST.
  const rows = names.map((name) => ({
    userId: randomUUID(),
    memberId: randomUUID(),
    name,
  }));

  return prisma.$transaction(async (tx) => {
    // Re-checked under the group lock, so a delete, an archive or a demotion committed after
    // the check above can't let the add through.
    const group = await lockGroupForUpdate(tx, groupId);
    if (!group) throw new RequestError(GROUP_NOT_FOUND, 404);

    const lockedMembership = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: currentUser.id } },
      select: { role: true },
    });
    if (!lockedMembership) throw new RequestError(GROUP_NOT_FOUND, 404);
    if (lockedMembership.role !== "ADMIN") throw new RequestError(ADMINS_ONLY_MESSAGE, 403);
    if (group.isArchived) throw new RequestError(ARCHIVED_MESSAGE);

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
  }, GROUP_TX_OPTIONS);
}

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

    const names = parseGuestNames(body);

    const currentUser = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!currentUser) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const idem = await beginIdempotent(req, currentUser.id, body);
    if (idem.kind === "respond") return idem.response;

    let members;
    try {
      members = await addGuests(groupId, currentUser, names);
    } catch (error) {
      if (idem.kind === "claimed") await idem.release();
      throw error;
    }

    const responseBody = { members, addedCount: members.length };
    if (idem.kind === "claimed") await idem.complete(201, responseBody);

    // No user event or user-cache invalidation for the placeholder: it has no SSE channel and
    // no personal caches. Real members refresh via the group event.
    await notifyGroupChanged(groupId, "MEMBER_ADDED");

    return NextResponse.json(responseBody, { status: 201 });
  } catch (error) {
    return errorResponse("Add placeholder member error:", error);
  }
}

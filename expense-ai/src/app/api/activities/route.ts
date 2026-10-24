import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { getCache, setCache } from "@/lib/cache";
import { errorResponse } from "@/lib/http";
import type { Prisma } from "@/generated/prisma";

const FEED_SIZE = 30;

// Stored messages written before the email fallback was removed can embed an email; the
// feed reaches members who never shared a group with that person, so redact on read.
const EMAIL_PATTERN = /[^\s@"]+@[^\s@"]+\.[A-Za-z]{2,}/g;

function redactEmails(message: string) {
  // Legacy writers put the email fallback only outside quotes; quoted text is a user-typed description or group name.
  const firstQuote = message.indexOf('"');
  const lastQuote = message.lastIndexOf('"');
  if (firstQuote === lastQuote) {
    return message.replace(EMAIL_PATTERN, "Someone");
  }
  return (
    message.slice(0, firstQuote).replace(EMAIL_PATTERN, "Someone") +
    message.slice(firstQuote, lastQuote + 1) +
    message.slice(lastQuote + 1).replace(EMAIL_PATTERN, "Someone")
  );
}

type FeedActivity = { type: string; groupId: string | null; userId: string; metadata: Prisma.JsonValue };

function metadataObject(metadata: Prisma.JsonValue) {
  // Json metadata may be null, an array or a primitive on old rows.
  return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : null;
}

// An individual payment row: legacy EXPENSE_ADDED rows carry splitUserIds; newer added/edited/deleted
// rows also carry participantIds. Legacy edited/deleted rows carry neither and stay actor-only.
function soloSplit(activity: FeedActivity) {
  const metadata = metadataObject(activity.metadata);
  if (activity.groupId !== null || !metadata) {
    return null;
  }
  const splitUserIds = Array.isArray(metadata.splitUserIds) ? metadata.splitUserIds : null;
  if (!splitUserIds && !Array.isArray(metadata.participantIds)) {
    return null;
  }
  return { splitUserIds, paidById: metadata.paidById };
}

const ACTOR_VERBS = [' added "', ' updated "', ' deleted "'];

const ANONYMOUS_FALLBACK: Record<string, string> = {
  EXPENSE_EDITED: "Someone updated an expense",
  EXPENSE_DELETED: "Someone deleted an expense",
};

function anonymiseActor(message: string, actorName: string | null, type: string) {
  const actor = displayName({ name: actorName });
  if (ACTOR_VERBS.some((verb) => message.startsWith(`${actor}${verb}`))) {
    return `Someone${message.slice(actor.length)}`;
  }
  // The actor may have been renamed since the row was written; the first verb follows the name.
  const verbIndexes = ACTOR_VERBS.map((verb) => message.indexOf(verb)).filter((index) => index !== -1);
  if (verbIndexes.length > 0) {
    return `Someone${message.slice(Math.min(...verbIndexes))}`;
  }
  return ANONYMOUS_FALLBACK[type] ?? "Someone added an expense";
}

function sanitizeMetadata(activity: FeedActivity, viewerId: string, viewerActsAsPayer: boolean) {
  const metadata = metadataObject(activity.metadata);
  if (!metadata) {
    return activity.metadata;
  }

  // participantIds exists only for the server-side feed filter; it names co-participants, so no viewer gets it.
  const { addedUserEmails, addedUserEmail, ...rest } = metadata;
  delete rest.participantIds;
  const solo = soloSplit(activity);
  // A solo non-payer may know only their own part (PRIV-5); co-participant ids can be turned into names.
  if (solo && !viewerActsAsPayer) {
    return solo.splitUserIds
      ? { ...rest, splitUserIds: solo.splitUserIds.includes(viewerId) ? [viewerId] : [] }
      : rest;
  }
  if (activity.type !== "MEMBER_ADDED") {
    return rest;
  }

  const added = rest.addedUserIds ?? addedUserEmails ?? rest.placeholderNames;
  const addedCount = Array.isArray(added) ? added.length : addedUserEmail || rest.placeholderName ? 1 : 0;
  return { ...rest, addedCount };
}

export async function GET() {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const cacheKey = `activities:${user.id}`;
    const cached = await getCache(cacheKey);
    if (cached) return NextResponse.json(cached);

    const memberships = await prisma.groupMember.findMany({
      where: {
        userId: user.id,
      },
      select: {
        groupId: true,
      },
    });

    const groupIds = memberships.map((membership) => membership.groupId);

    // Filtered in the DB, so the viewer's rows never fall outside a platform-wide window of
    // newer solo rows. A guest's payments are recorded by its owner, so userId covers them.
    const soloWhere: Prisma.ActivityWhereInput = {
      groupId: null,
      OR: [
        { userId: user.id },
        { metadata: { path: ["splitUserIds"], array_contains: [user.id] } },
        { metadata: { path: ["participantIds"], array_contains: [user.id] } },
        { metadata: { path: ["paidById"], equals: user.id } },
        { metadata: { path: ["payerId"], equals: user.id } },
        { metadata: { path: ["receiverId"], equals: user.id } },
      ],
    };

    const [groupActivities, soloActivities] = await Promise.all([
      groupIds.length > 0
        ? prisma.activity.findMany({
            where: {
              groupId: { in: groupIds },
            },
            orderBy: {
              createdAt: "desc",
            },
            include: {
              user: { select: { name: true } },
              group: { select: { name: true } },
            },
            take: FEED_SIZE,
          })
        : Promise.resolve([]),
      prisma.activity.findMany({
        where: soloWhere,
        orderBy: {
          createdAt: "desc",
        },
        include: {
          user: { select: { name: true } },
          group: { select: { name: true } },
        },
        take: FEED_SIZE,
      }),
    ]);

    const soloPayerIds = [
      ...new Set(soloActivities.map((activity) => metadataObject(activity.metadata)?.paidById)),
    ].filter((id): id is string => typeof id === "string" && id !== user.id);
    // A guest cannot sign in, so its owner acts as the payer of what the guest paid.
    const ownGuestPayerIds = new Set(
      soloPayerIds.length > 0
        ? (
            await prisma.user.findMany({
              where: { id: { in: soloPayerIds }, isPlaceholder: true, placeholderOwnerId: user.id },
              select: { id: true },
            })
          ).map((guest) => guest.id)
        : []
    );
    const actsAsPayer = (paidById: unknown) =>
      paidById === user.id || (typeof paidById === "string" && ownGuestPayerIds.has(paidById));

    const feed = [...groupActivities, ...soloActivities]
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(0, FEED_SIZE)
      .map((activity) => {
        const solo = soloSplit(activity);
        // The actor entered every share on their own row, so they keep the full view (Q33: the adder edits it).
        const viewerActsAsPayer = solo !== null && (actsAsPayer(solo.paidById) || activity.userId === user.id);
        const metadata = sanitizeMetadata(activity, user.id, viewerActsAsPayer);
        if (solo && !viewerActsAsPayer && activity.userId !== user.id && activity.userId !== solo.paidById) {
          return {
            ...activity,
            userId: null,
            user: { name: null },
            message: redactEmails(anonymiseActor(activity.message, activity.user.name, activity.type)),
            metadata,
          };
        }
        return { ...activity, message: redactEmails(activity.message), metadata };
      });

    await setCache(cacheKey, feed, 60);
    return NextResponse.json(feed);
  } catch (error) {
    return errorResponse("Activities fetch error", error);
  }
}

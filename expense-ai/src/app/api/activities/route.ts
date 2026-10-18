import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { getCache, setCache } from "@/lib/cache";
import { logRouteError } from "@/lib/http";
import type { Prisma } from "@/generated/prisma";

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

function soloSplit(activity: FeedActivity) {
  const { metadata } = activity;
  if (activity.groupId !== null || !metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  return Array.isArray(metadata.splitUserIds) ? { splitUserIds: metadata.splitUserIds, paidById: metadata.paidById } : null;
}

function metadataPaidById(metadata: Prisma.JsonValue) {
  return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata.paidById : undefined;
}

function anonymiseActor(message: string, actorName: string | null) {
  const verb = ' added "';
  const ownPrefix = `${displayName({ name: actorName })}${verb}`;
  if (message.startsWith(ownPrefix)) {
    return `Someone${message.slice(ownPrefix.length - verb.length)}`;
  }
  // The actor may have been renamed since the row was written.
  const verbIndex = message.indexOf(verb);
  return verbIndex === -1 ? "Someone added an expense" : `Someone${message.slice(verbIndex)}`;
}

function sanitizeMetadata(activity: FeedActivity, viewerId: string, viewerActsAsPayer: boolean) {
  const { metadata } = activity;
  // Json metadata may be null, an array or a primitive on old rows; only objects carry emails.
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return metadata;
  }

  const { addedUserEmails, addedUserEmail, ...rest } = metadata;
  const solo = soloSplit(activity);
  // A solo non-payer may know only their own part (PRIV-5); co-participant ids can be turned into names.
  if (solo && !viewerActsAsPayer) {
    return { ...rest, splitUserIds: solo.splitUserIds.includes(viewerId) ? [viewerId] : [] };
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

    const [groupActivities, recentSoloActivities] = await Promise.all([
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
            take: 30,
          })
        : Promise.resolve([]),
      prisma.activity.findMany({
        where: {
          groupId: null,
        },
        orderBy: {
          createdAt: "desc",
        },
        include: {
          user: { select: { name: true } },
          group: { select: { name: true } },
        },
        take: 50,
      }),
    ]);

    const soloPayerIds = [...new Set(recentSoloActivities.map((activity) => metadataPaidById(activity.metadata)))]
      .filter((id): id is string => typeof id === "string" && id !== user.id);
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

    const soloActivities = recentSoloActivities.filter((activity) => {
      if (activity.userId === user.id) {
        return true;
      }

      const metadata =
        activity.metadata && typeof activity.metadata === "object"
          ? (activity.metadata as {
              splitUserIds?: unknown;
              paidById?: unknown;
              payerId?: unknown;
              receiverId?: unknown;
            })
          : null;

      if (!metadata) {
        return false;
      }

      if (Array.isArray(metadata.splitUserIds) && metadata.splitUserIds.includes(user.id)) {
        return true;
      }

      return actsAsPayer(metadata.paidById) || metadata.payerId === user.id || metadata.receiverId === user.id;
    });

    const dedupedActivities = [...groupActivities, ...soloActivities]
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .filter((activity, index, allActivities) => {
        return allActivities.findIndex((candidate) => candidate.id === activity.id) === index;
      })
      .slice(0, 30)
      .map((activity) => {
        const solo = soloSplit(activity);
        const viewerActsAsPayer = solo !== null && actsAsPayer(solo.paidById);
        const metadata = sanitizeMetadata(activity, user.id, viewerActsAsPayer);
        if (solo && !viewerActsAsPayer && activity.userId !== user.id && activity.userId !== solo.paidById) {
          return {
            ...activity,
            userId: null,
            user: { name: null },
            message: redactEmails(anonymiseActor(activity.message, activity.user.name)),
            metadata,
          };
        }
        return { ...activity, message: redactEmails(activity.message), metadata };
      });

    await setCache(cacheKey, dedupedActivities, 60);
    return NextResponse.json(dedupedActivities);
  } catch (error) {
    logRouteError("Activities fetch error", error);
    return NextResponse.json(
      { message: "Something went wrong" },
      { status: 500 }
    );
  }
}

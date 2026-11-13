import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { findUserByEmailWithSelect, isDeletedAccountEmail } from "@/lib/users";
import { getCache, setCache } from "@/lib/cache";
import { errorResponse } from "@/lib/http";

export async function GET() {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });

    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const cacheKey = `friends:${user.id}`;
    const cached = await getCache(cacheKey);
    if (cached) return NextResponse.json(cached);

    // 1. Get all members of all groups I'm in
    const groupMembers = await prisma.groupMember.findMany({
      where: {
        group: {
          members: {
            some: { userId: user.id }
          }
        },
        userId: { not: user.id },
        user: { isPlaceholder: false }
      },
      select: {
        user: {
          select: { id: true, name: true, email: true }
        }
      }
    });

    // 2. Get all participants of solo transactions I'm in
    const soloExpenses = await prisma.expense.findMany({
      where: {
        groupId: null,
        OR: [
          { paidById: user.id },
          { splits: { some: { userId: user.id } } }
        ]
      },
      include: {
        payer: { select: { id: true, name: true, email: true, isPlaceholder: true, placeholderOwnerId: true } },
        splits: { include: { user: { select: { id: true, name: true, email: true, isPlaceholder: true } } } }
      }
    });

    const soloSettlements = await prisma.settlement.findMany({
      where: {
        groupId: null,
        OR: [
          { payerId: user.id },
          { receiverId: user.id }
        ]
      },
      include: {
        payer: { select: { id: true, name: true, email: true, isPlaceholder: true } },
        receiver: { select: { id: true, name: true, email: true, isPlaceholder: true } }
      }
    });

    type Person = { id: string; name: string | null; email: string; isPlaceholder?: boolean };
    const friendsMap = new Map<string, Person>();

    // Guests (placeholders) are excluded — they are not real, reusable friends
    // and must never surface in group add-member suggestions.
    const addFriend = (person: Person) => {
      if (!person.isPlaceholder) friendsMap.set(person.id, person);
    };

    groupMembers.forEach(m => {
      friendsMap.set(m.user.id, m.user);
    });

    // A non-payer only knows the payer; the other participants of that payment are strangers to them.
    // A guest cannot sign in, so its owner acts as the payer of what the guest paid.
    soloExpenses.forEach((exp) => {
      const { placeholderOwnerId, ...payer } = exp.payer;
      if (exp.paidById !== user.id && !(payer.isPlaceholder && placeholderOwnerId === user.id)) {
        addFriend(payer);
        return;
      }
      exp.splits.forEach((s) => {
        if (s.userId !== user.id) addFriend(s.user);
      });
    });

    soloSettlements.forEach((s) => {
      if (s.payerId !== user.id) addFriend(s.payer);
      if (s.receiverId !== user.id) addFriend(s.receiver);
    });

    // A deleted account stays in old individual payments, but is nobody to add or pay any more.
    const friends = Array.from(friendsMap.values()).filter((friend) => !isDeletedAccountEmail(friend.email));
    await setCache(cacheKey, friends, 300);
    return NextResponse.json(friends);
  } catch (error) {
    return errorResponse("Friends fetch error", error);
  }
}

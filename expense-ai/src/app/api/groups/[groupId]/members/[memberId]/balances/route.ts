import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { buildViewerBalances, loadGroupLedger } from "@/lib/group-ledger";
import { findUserByEmailWithSelect } from "@/lib/users";
import { errorResponse } from "@/lib/http";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ groupId: string; memberId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { groupId, memberId } = await params;

    const currentUser = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });

    if (!currentUser) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const requesterMembership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: currentUser.id } },
      select: { group: { select: { simplifyDebts: true } } },
    });

    if (!requesterMembership) {
      return NextResponse.json(
        { message: "You are not a member of this group" },
        { status: 403 }
      );
    }

    const targetMembership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: memberId } },
      select: { userId: true },
    });

    if (!targetMembership) {
      return NextResponse.json(
        { message: "Member not found in this group" },
        { status: 404 }
      );
    }

    // Same full ledger and mode as the exit rule, so settling these rows is exactly what lets
    // the member leave or be removed.
    const ledger = await loadGroupLedger(prisma, groupId);
    const { debts } = buildViewerBalances(ledger, memberId, requesterMembership.group.simplifyDebts);

    // Positive amount => the member is owed by the counterparty; negative => the
    // member owes the counterparty. The UI maps this to payer/receiver.
    return NextResponse.json({ balances: debts });
  } catch (error) {
    return errorResponse("Member balances error:", error);
  }
}

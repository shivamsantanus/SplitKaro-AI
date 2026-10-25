import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { findUserByEmailWithSelect } from "@/lib/users";
import { notifySoloParticipants } from "@/lib/solo-participants";
import { undoSettlement } from "@/lib/settlement-undo-service";
import { errorResponse } from "@/lib/http";
import { pushSettlementChange } from "@/lib/push-service";

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ settlementId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const user = await findUserByEmailWithSelect(session.user.email, { id: true, name: true });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const { settlementId } = await params;
    const undone = await undoSettlement(settlementId, user);

    if (undone.groupId) {
      // Either side may have left the group, and a former member has no member row to clear through.
      await notifyGroupChanged(undone.groupId, "SETTLEMENT_DELETED", {
        departedUserIds: [undone.payerId, undone.receiverId],
      });
    } else {
      await notifySoloParticipants([user.id, undone.payerId, undone.receiverId], "SETTLEMENT_DELETED");
    }
    pushSettlementChange("undone", user.id, undone);

    return NextResponse.json({ message: "Payment deleted" }, { status: 200 });
  } catch (error) {
    return errorResponse("Delete settlement error", error);
  }
}

import { RequestError } from "@/lib/http";
import type { LedgerClient } from "@/lib/group-ledger";
import { actsAsSoloPayer } from "@/lib/solo-participants";

export const EXPENSE_NOT_YOURS = "Only the person who added this expense can change it";
export const SETTLEMENT_NOT_PARTY = "Only the payer or the receiver can record this payment";
export const SETTLEMENT_UNDO_FORBIDDEN = "Only the person who recorded this payment, its payer or its receiver can undo it";

export const expenseNotYoursError = () => new RequestError(EXPENSE_NOT_YOURS, 403, "EXPENSE_NOT_YOURS");
export const settlementNotPartyError = () => new RequestError(SETTLEMENT_NOT_PARTY, 403, "SETTLEMENT_NOT_PARTY");
export const settlementUndoForbiddenError = () =>
  new RequestError(SETTLEMENT_UNDO_FORBIDDEN, 403, "SETTLEMENT_UNDO_FORBIDDEN");

export type GroupRoster = { memberIds: Set<string>; adminIds: Set<string> };

type GuestRef = { id: string; isPlaceholder: boolean };

export function isGroupAdminRole(role: string) {
  return role === "ADMIN";
}

export async function loadGroupRoster(client: LedgerClient, groupId: string): Promise<GroupRoster> {
  const members = await client.groupMember.findMany({ where: { groupId }, select: { userId: true, role: true } });
  return {
    memberIds: new Set(members.map((member) => member.userId)),
    adminIds: new Set(members.filter((member) => isGroupAdminRole(member.role)).map((member) => member.userId)),
  };
}

// Only the adder edits or deletes a group expense (Q33). Rows from before tracking, or whose adder's
// account is gone or who has left the group, fall back to the payer; a guest payer can't sign in, so admins act for it.
export function canManageGroupExpense(
  expense: { createdById: string | null; paidById: string; payer: { isPlaceholder: boolean } },
  viewerId: string,
  roster: GroupRoster
): boolean {
  if (!roster.memberIds.has(viewerId)) return false;
  if (expense.createdById && roster.memberIds.has(expense.createdById)) return expense.createdById === viewerId;
  if (!expense.payer.isPlaceholder && roster.memberIds.has(expense.paidById)) return expense.paidById === viewerId;
  return roster.adminIds.has(viewerId);
}

// Individual payments: the adder; rows from before tracking count as added by the payer, whose guest's owner acts for it.
export function canManageSoloExpense(
  expense: { createdById: string | null; paidById: string; payer: { isPlaceholder: boolean; placeholderOwnerId: string | null } },
  viewerId: string
): boolean {
  if (expense.createdById) return expense.createdById === viewerId;
  return actsAsSoloPayer(expense, viewerId);
}

// Q29: a group payment is recorded by its payer or receiver. A guest can't sign in, so a payment with
// one guest side is recorded by the member side or an admin, and one between two guests by an admin.
export function canRecordGroupSettlement(
  payer: GuestRef,
  receiver: GuestRef,
  requesterId: string,
  requesterIsAdmin: boolean
): boolean {
  const people = [payer, receiver].filter((person) => !person.isPlaceholder);
  if (people.some((person) => person.id === requesterId)) return true;
  return people.length < 2 && requesterIsAdmin;
}

// Q31: whoever recorded a payment may undo it, and so may anyone who could record it now.
export function canUndoGroupSettlement(
  settlement: { createdById: string | null; payer: GuestRef; receiver: GuestRef },
  requesterId: string,
  requesterIsAdmin: boolean
): boolean {
  return (
    settlement.createdById === requesterId ||
    canRecordGroupSettlement(settlement.payer, settlement.receiver, requesterId, requesterIsAdmin)
  );
}

export function canUndoSoloSettlement(
  settlement: { createdById: string | null; payerId: string; receiverId: string },
  requesterId: string
): boolean {
  return (
    settlement.createdById === requesterId || settlement.payerId === requesterId || settlement.receiverId === requesterId
  );
}

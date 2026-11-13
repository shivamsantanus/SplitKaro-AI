import prisma from "@/lib/prisma";
import { RequestError } from "@/lib/http";
import type { LedgerClient } from "@/lib/group-ledger";
import { invalidateUserCaches } from "@/lib/cache-invalidation";
import { publishUserEvent } from "@/lib/realtime";
import { isDeletedAccountEmail, lockUsersForWrite } from "@/lib/users";
import { LIMITS, parseMoney, parseSplits, type SplitInput } from "@/lib/validation";

export type { SplitInput };

export const NOT_A_PARTICIPANT =
  "You must be part of an individual payment you create or edit";
const PARTICIPANTS_GONE = "One or more participants no longer exist";

type ValidateInput = {
  callerId: string;
  payerId: unknown;
  splits: unknown;
  amount: number;
};

type SoloPayerRef = {
  paidById: string;
  payer: { isPlaceholder: boolean; placeholderOwnerId: string | null };
};

// A guest cannot sign in, so its owner acts as the payer of what the guest paid.
export function actsAsSoloPayer(expense: SoloPayerRef, userId: string): boolean {
  return (
    expense.paidById === userId ||
    (expense.payer.isPlaceholder && expense.payer.placeholderOwnerId === userId)
  );
}

// Individual ("solo") payments have no group to scope participants to, so the
// counterparty rules are enforced here instead. Adding a real account by email
// is a supported product flow, so real users stay open; the closed parts are
// that the caller must be in the payment, and that placeholder guests are
// private to whoever created them. Inside a transaction, pass its client so the lookup
// doesn't need a second pool connection while the transaction holds its locks.
export async function validateSoloParticipants(
  { callerId, payerId, splits, amount }: ValidateInput,
  client: LedgerClient = prisma
): Promise<SplitInput[]> {
  if (typeof payerId !== "string" || !payerId) {
    throw new RequestError("Payer is required");
  }

  const normalized = parseSplits(splits, { amount, max: LIMITS.SPLITS_MAX, preferUserId: payerId });

  if (!normalized) {
    throw new RequestError("Splits are required for individual payments");
  }

  const participantIds = [...new Set([payerId, ...normalized.map((split) => split.userId)])];

  if (!participantIds.includes(callerId)) {
    throw new RequestError(NOT_A_PARTICIPANT, 403);
  }

  // A payment with only the payer in it moves no money and shows up in nobody's balances.
  if (participantIds.length === 1) {
    throw new RequestError("An individual payment needs someone other than the payer");
  }

  await assertParticipantsUsable(client, callerId, participantIds);

  return normalized;
}

async function assertParticipantsUsable(client: LedgerClient, callerId: string, participantIds: string[]) {
  const participants = await client.user.findMany({
    where: { id: { in: participantIds } },
    select: { id: true, email: true, isPlaceholder: true, placeholderOwnerId: true },
  });

  // A deleted account keeps its row, but can no longer take part in anything new.
  if (participants.length !== participantIds.length || participants.some((participant) => isDeletedAccountEmail(participant.email))) {
    throw new RequestError(PARTICIPANTS_GONE);
  }

  // A guest belongs to exactly one owner. Group-scoped guests have a null
  // placeholderOwnerId, so this also keeps them out of solo payments.
  const foreignGuest = participants.some(
    (participant) =>
      participant.isPlaceholder && participant.placeholderOwnerId !== callerId
  );

  if (foreignGuest) {
    throw new RequestError("You can only include guests you created");
  }
}

// Called inside the write's transaction: the checks above ran unlocked, and an account deleted
// since then must not end up in a new payment with a balance nobody can settle.
export async function assertParticipantsStillLive(tx: LedgerClient, participantIds: string[]) {
  if ((await lockUsersForWrite(tx, participantIds)).length > 0) throw new RequestError(PARTICIPANTS_GONE);
}

// Settling an individual payment moves money between exactly two people, so
// the caller must be one of them - otherwise anyone could mark a debt between
// two strangers as paid and erase it from both ledgers.
export async function validateSoloSettlement({
  callerId,
  payerId,
  receiverId,
  amount,
}: {
  callerId: string;
  payerId: unknown;
  receiverId: unknown;
  amount: unknown;
}): Promise<number> {
  const value = parseMoney(amount);

  if (typeof payerId !== "string" || !payerId.trim() || typeof receiverId !== "string" || !receiverId.trim()) {
    throw new RequestError("Payer and receiver are required");
  }

  if (payerId === receiverId) {
    throw new RequestError("Payer and receiver must be different users");
  }

  if (callerId !== payerId && callerId !== receiverId) {
    throw new RequestError(NOT_A_PARTICIPANT, 403);
  }

  await assertParticipantsUsable(prisma, callerId, [payerId, receiverId]);

  return value;
}

// Post-commit fan-out: caches are cleared before the event goes out, so a client refetching on
// it never re-reads a stale entry. Both helpers are bounded and fail open, so this never throws.
export async function notifySoloParticipants(userIds: Iterable<string>, eventType: string): Promise<void> {
  const ids = [...new Set(userIds)];
  await Promise.all(ids.map((id) => invalidateUserCaches(id)));
  await Promise.all(ids.map((id) => publishUserEvent(id, eventType)));
}

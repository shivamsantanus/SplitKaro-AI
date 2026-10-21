export type DebtSummary = {
  userId: string;
  name: string;
  amount: number;
};

type MemberInfo = {
  userId: string;
  name: string;
};

type ExpenseInfo = {
  paidById: string;
  splits: {
    userId: string;
    amount: number;
  }[];
};

type SettlementInfo = {
  payerId: string;
  receiverId: string;
  amount: number;
};

type SimplifiedTransfer = {
  fromUserId: string;
  toUserId: string;
  amount: number;
};

// Legacy rows hold unrounded splits such as 12.125. Each amount is converted to whole paise
// once, rounding halves away from zero, and the same integer is added to both sides, so the
// balances always sum to exactly zero. The epsilon absorbs float noise like 33.33 * 100.
export function toPaise(amount: number): number {
  return Math.sign(amount) * Math.round(Math.abs(amount) * 100 + 1e-6);
}

function fromPaise(paise: number): number {
  return paise / 100 || 0;
}

// One definition of "settled" for the display filters and the exit/delete guards: anything
// that rounds to zero paise. A 1-paisa balance is real, shown and settleable.
export function isSettledAmount(amount: number): boolean {
  return toPaise(amount) === 0;
}

function addPaise(map: Map<string, number>, key: string, paise: number) {
  map.set(key, (map.get(key) ?? 0) + paise);
}

export function buildNetBalances(
  members: MemberInfo[],
  expenses: ExpenseInfo[],
  settlements: SettlementInfo[]
) {
  const paise = new Map<string, number>();
  const memberIds = new Set(members.map((member) => member.userId));

  for (const member of members) {
    paise.set(member.userId, 0);
  }

  for (const expense of expenses) {
    if (!memberIds.has(expense.paidById)) {
      continue;
    }

    for (const split of expense.splits) {
      if (!memberIds.has(split.userId) || split.userId === expense.paidById) {
        continue;
      }

      const p = toPaise(split.amount);
      addPaise(paise, expense.paidById, p);
      addPaise(paise, split.userId, -p);
    }
  }

  for (const settlement of settlements) {
    if (!memberIds.has(settlement.payerId) || !memberIds.has(settlement.receiverId)) {
      continue;
    }

    const p = toPaise(settlement.amount);
    addPaise(paise, settlement.payerId, p);
    addPaise(paise, settlement.receiverId, -p);
  }

  const balances = new Map<string, number>();
  for (const [userId, value] of paise) {
    balances.set(userId, fromPaise(value));
  }
  return balances;
}

export function simplifyGroupDebts(
  balances: Map<string, number>
) {
  const entries = Array.from(balances.entries()).map(([userId, amount]) => ({ userId, paise: toPaise(amount) }));
  const debtors = entries
    .filter((entry) => entry.paise < 0)
    .map((entry) => ({ userId: entry.userId, paise: -entry.paise }))
    .sort((a, b) => b.paise - a.paise);
  const creditors = entries
    .filter((entry) => entry.paise > 0)
    .sort((a, b) => b.paise - a.paise);

  const transfers: SimplifiedTransfer[] = [];
  let debtorIndex = 0;
  let creditorIndex = 0;

  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const debtor = debtors[debtorIndex];
    const creditor = creditors[creditorIndex];
    const paise = Math.min(debtor.paise, creditor.paise);

    transfers.push({
      fromUserId: debtor.userId,
      toUserId: creditor.userId,
      amount: fromPaise(paise),
    });

    debtor.paise -= paise;
    creditor.paise -= paise;

    if (debtor.paise === 0) {
      debtorIndex += 1;
    }

    if (creditor.paise === 0) {
      creditorIndex += 1;
    }
  }

  return transfers;
}

export type GroupDebt = {
  fromUserId: string;
  fromName: string;
  toUserId: string;
  toName: string;
  amount: number;
};

// Full pairwise "who owes whom" across every member (used when simplifyDebts is
// off). Nets each unordered pair's direct expenses and settlements.
export function buildPairwiseTransfers(
  members: MemberInfo[],
  expenses: ExpenseInfo[],
  settlements: SettlementInfo[]
): SimplifiedTransfer[] {
  const memberIds = new Set(members.map((member) => member.userId));
  const owes = new Map<string, number>();
  const add = (debtor: string, creditor: string, paise: number) => {
    addPaise(owes, `${debtor}:${creditor}`, paise);
  };

  for (const expense of expenses) {
    if (!memberIds.has(expense.paidById)) {
      continue;
    }
    for (const split of expense.splits) {
      if (!memberIds.has(split.userId) || split.userId === expense.paidById) {
        continue;
      }
      add(split.userId, expense.paidById, toPaise(split.amount));
    }
  }

  for (const settlement of settlements) {
    if (!memberIds.has(settlement.payerId) || !memberIds.has(settlement.receiverId)) {
      continue;
    }
    add(settlement.payerId, settlement.receiverId, -toPaise(settlement.amount));
  }

  const transfers: SimplifiedTransfer[] = [];
  for (let i = 0; i < members.length; i += 1) {
    for (let j = i + 1; j < members.length; j += 1) {
      const a = members[i].userId;
      const b = members[j].userId;
      const net = (owes.get(`${a}:${b}`) ?? 0) - (owes.get(`${b}:${a}`) ?? 0);
      if (net > 0) {
        transfers.push({ fromUserId: a, toUserId: b, amount: fromPaise(net) });
      } else if (net < 0) {
        transfers.push({ fromUserId: b, toUserId: a, amount: fromPaise(-net) });
      }
    }
  }

  return transfers;
}

export function describeTransfers(
  members: MemberInfo[],
  transfers: SimplifiedTransfer[]
): GroupDebt[] {
  const memberNames = new Map(members.map((member) => [member.userId, member.name]));
  return transfers.map((transfer) => ({
    fromUserId: transfer.fromUserId,
    fromName: memberNames.get(transfer.fromUserId) ?? "Unknown User",
    toUserId: transfer.toUserId,
    toName: memberNames.get(transfer.toUserId) ?? "Unknown User",
    amount: transfer.amount,
  }));
}

export function getUserDebtSummaries(
  currentUserId: string,
  members: MemberInfo[],
  transfers: SimplifiedTransfer[]
) {
  const memberNames = new Map(members.map((member) => [member.userId, member.name]));
  const debts: DebtSummary[] = [];

  for (const transfer of transfers) {
    if (transfer.fromUserId === currentUserId) {
      debts.push({
        userId: transfer.toUserId,
        name: memberNames.get(transfer.toUserId) ?? "Unknown User",
        amount: -transfer.amount,
      });
    } else if (transfer.toUserId === currentUserId) {
      debts.push({
        userId: transfer.fromUserId,
        name: memberNames.get(transfer.fromUserId) ?? "Unknown User",
        amount: transfer.amount,
      });
    }
  }

  return debts.filter((debt) => !isSettledAmount(debt.amount));
}

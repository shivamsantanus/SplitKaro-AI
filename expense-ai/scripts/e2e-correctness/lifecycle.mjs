import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { RUN, addMembers, call, check, createGroup, makeUser, q, redis, sql } from "../e2e-security/lib.mjs";

const UNSETTLED_LEAVE = "You can only leave after all your balances in this group are settled.";
const UNSETTLED_REMOVE = "A member can only be removed after all of their balances in this group are settled.";
const GROUP_UNSETTLED = "Settle all balances before deleting this group";
const FORMER_EXPENSE = "This expense involves someone who left the group";
const FORMER_BALANCES = "Someone who left this group still has balances, so debts must stay simplified";
const MISSING_GROUP = "00000000-0000-4000-8000-000000000000";
const FORMER_TOO_LARGE = "This payment is more than the balance with someone who left the group";
const FORMER_DIRECTION = "This payment goes the wrong way for the balance with someone who left the group";
const BOTH_FORMER = "One person in this payment must be a current member of this group";
const NOT_MEMBERS = "Payer and receiver must both be members of this group";

const show = (res) => `${res.status} ${res.text.slice(0, 160)}`;
const num = (s) => Number(sql(s));
const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 0.005;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let userSeq = 0;
const users = (n, tag) => Promise.all(Array.from({ length: n }, () => makeUser(`lc-${tag}${++userSeq}`)));

const post = (u, path, body, headers) => call(path, { method: "POST", bearer: u.token, body, headers });
const put = (u, path, body) => call(path, { method: "PUT", bearer: u.token, body });
const del = (u, path) => call(path, { method: "DELETE", bearer: u.token });
const detail = (u, g) => call(`/api/groups/${g}`, { bearer: u.token });
const listEntry = async (u, g, archived = false) => {
  const res = await call(`/api/groups${archived ? "?archived=true" : ""}`, { bearer: u.token });
  return Array.isArray(res.json) ? res.json.find((x) => x.id === g) : undefined;
};
const leave = (u, g) => post(u, `/api/groups/${g}/leave`);
const removeMember = (admin, g, uid) => del(admin, `/api/groups/${g}/members/${uid}`);
const setSimplify = (admin, g, value) => put(admin, `/api/groups/${g}`, { simplifyDebts: value });
const expense = (u, g, amount, splits, extra = {}) =>
  post(u, "/api/expenses", { groupId: g, amount, description: `lc-exp-${RUN}`, splits, ...extra });
const settle = (u, g, amount, payerId, receiverId) => post(u, "/api/settlements", { groupId: g, amount, payerId, receiverId });
const isMember = (g, uid) => num(`select count(*) from "GroupMember" where "groupId"=${q(g)} and "userId"=${q(uid)}`) === 1;
const groupExists = (g) => num(`select count(*) from "Group" where id=${q(g)}`) === 1;
const simplifyOf = (g) => sql(`select "simplifyDebts" from "Group" where id=${q(g)}`);
const dropMembership = (g, uid) => sql(`delete from "GroupMember" where "groupId"=${q(g)} and "userId"=${q(uid)}`);
const errIs = (res, status, message, code) =>
  res.status === status && res.json?.message === message && (code === undefined || res.json?.code === code);
const loose = (res, status) => res.status === status && typeof res.json?.message === "string";
const debtKey = (rows) => (rows ?? []).map((d) => `${d.userId}:${Math.round(d.amount * 100)}`).sort().join(",");
const transferKey = (rows) =>
  (rows ?? []).map((d) => `${d.fromUserId}>${d.toUserId}:${Math.round(d.amount * 100)}`).sort().join(",");

async function bust(g, members) {
  const r = await redis();
  await r.del(members.flatMap((u) => [`group:${g}:${u.id}`, `groups:${u.id}:active`, `groups:${u.id}:archived`]));
}

async function addGuest(admin, g, name = "Guest") {
  const res = await post(admin, `/api/groups/${g}/members/placeholder`, { name });
  return res.json?.members?.[0]?.userId;
}

async function subscribe(channels) {
  const sub = (await redis()).duplicate();
  sub.on("error", () => {});
  await sub.connect();
  const got = [];
  let groupId = null;
  await sub.subscribe(channels, (message, channel) => {
    let data = null;
    try { data = JSON.parse(message); } catch {}
    got.push({ channel, data, groupGone: groupId ? !groupExists(groupId) : null });
  });
  return { got, watchGroup: (g) => { groupId = g; }, close: () => sub.quit().catch(() => {}) };
}

// A pays 100 for B, B pays 100 for C: B's net is 0 but B owes A and C owes B pairwise.
async function cycleGroup(tag, simplify) {
  const [A, B, C] = await users(3, tag);
  const g = await createGroup(A, `lc-${tag}-${RUN}`);
  await addMembers(A, g, [B, C]);
  if (simplify) await setSimplify(A, g, true);
  const e1 = await expense(A, g, 100, [{ userId: B.id, amount: 100 }], { paidById: A.id });
  const e2 = await expense(B, g, 100, [{ userId: C.id, amount: 100 }], { paidById: B.id });
  if (e1.status !== 201 || e2.status !== 201) throw new Error(`cycle setup failed: ${show(e1)} / ${show(e2)}`);
  return { A, B, C, g };
}

async function section(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(`${name}: section ran without crashing`, false, error?.stack?.split("\n").slice(0, 3).join(" | ") ?? String(error));
  }
}

export default async function run() {
  await section("legacy routes", legacyRoutes);
  await section("simplified exit", simplifiedExit);
  await section("pairwise exit", pairwiseExit);
  await section("full-ledger balances", fullLedgerBalances);
  await section("list counterparty", listCounterparty);
  await section("simplify toggle", simplifyToggle);
  await section("former-member expenses", formerMemberExpenses);
  await section("group delete guard", groupDeleteGuard);
  await section("group delete success", groupDeleteSuccess);
  await section("group delete legacy guest", groupDeleteLegacyGuest);
  await section("group delete races", groupDeleteRaces);
  await section("existence oracle", existenceOracle);
  await section("archived consistency", archivedConsistency);
  await section("legacy half-paisa ledger", legacyHalfPaisaLedger);
  await section("one-paisa balances", onePaisaBalances);
  await section("equal-split residue", equalSplitResidue);
  await section("former member name in list", formerMemberListName);
  await section("lock wait bound", lockWaitBound);
  await section("former-member settlement", formerMemberSettlement);
  await section("former-member settlement caps", formerMemberSettlementCaps);
  await section("former-member settlement races", formerMemberSettlementRaces);
}

// q5-legacy-routes-no-cache-invalidation, legacy-route-parity
async function legacyRoutes() {
  const [A, B, C, X] = await users(4, "leg");
  const g = await createGroup(A, `lc-legacy-${RUN}`);
  await addMembers(A, g, [B]);
  const r = await redis();

  await detail(A, g);
  await listEntry(A, g);
  check("legacy setup: A's group detail and list caches are populated after GETs",
    (await r.exists(`group:${g}:${A.id}`)) === 1 && (await r.exists(`groups:${A.id}:active`)) === 1);

  const desc = `lc-legacy-dated-${RUN}`;
  const le = await post(B, `/api/groups/${g}/expenses`, {
    amount: 100, description: desc, splits: [{ userId: A.id, amount: 100 }], transactionDate: "2026-01-02T00:00:00.000Z",
  });
  check("legacy expense POST valid body -> 201", le.status === 201, show(le));
  const storedDate = sql(`select to_char("transactionDate", 'YYYY-MM-DD') from "Expense" where "groupId"=${q(g)} and description=${q(desc)}`);
  check("legacy expense POST stores the sent transactionDate 2026-01-02", storedDate === "2026-01-02", `stored=${storedDate}`);
  check("legacy expense POST clears A's group:<gid>:<uid> cache key", (await r.exists(`group:${g}:${A.id}`)) === 0);
  check("legacy expense POST clears A's groups:<uid>:active cache key", (await r.exists(`groups:${A.id}:active`)) === 0);
  const dA = await detail(A, g);
  check("A's detail after legacy expense shows the expense and B owes nothing / A owes B 100",
    dA.json?.expenses?.length === 1 && debtKey(dA.json?.debts) === `${B.id}:-10000`, JSON.stringify(dA.json?.debts));
  const lA = await listEntry(A, g);
  check("A's list yourBalance after legacy expense is -100", near(lA?.yourBalance, -100), `yourBalance=${lA?.yourBalance}`);

  const undated = await post(B, `/api/groups/${g}/expenses`, { amount: 10, description: `lc-legacy-undated-${RUN}`, splits: [{ userId: A.id, amount: 10 }] });
  const age = Number(sql(`select abs(extract(epoch from (now() - "transactionDate"))) from "Expense" where "groupId"=${q(g)} and description=${q(`lc-legacy-undated-${RUN}`)}`));
  check("legacy expense POST without transactionDate -> 201 dated now", undated.status === 201 && age < 600, `${show(undated)} age=${age}s`);

  await detail(A, g);
  await listEntry(A, g);
  const ls = await post(A, `/api/groups/${g}/settlements`, { amount: 110, payerId: A.id, receiverId: B.id });
  check("legacy settlement POST valid body -> 201", ls.status === 201, show(ls));
  check("legacy settlement POST clears A's group:<gid>:<uid> cache key", (await r.exists(`group:${g}:${A.id}`)) === 0);
  check("legacy settlement POST clears A's groups:<uid>:active cache key", (await r.exists(`groups:${A.id}:active`)) === 0);
  const dA2 = await detail(A, g);
  check("A's detail after legacy settlement shows 1 settlement and no debts",
    dA2.json?.settlements?.length === 1 && (dA2.json?.debts ?? []).length === 0, `settlements=${dA2.json?.settlements?.length} debts=${JSON.stringify(dA2.json?.debts)}`);

  const decimals = await post(A, `/api/groups/${g}/settlements`, { amount: 33.333, payerId: A.id, receiverId: B.id });
  const decimalsStored = decimals.json?.id ? Number(sql(`select amount from "Settlement" where id=${q(decimals.json.id)}`)) : NaN;
  check("legacy settlement 33.333 (web computed amount) -> 201 stored rounded to 33.33",
    decimals.status === 201 && near(decimalsStored, 33.33) && Math.abs(decimalsStored - 33.33) < 1e-9, `${show(decimals)} stored=${decimalsStored}`);
  await post(B, `/api/groups/${g}/settlements`, { amount: 33.33, payerId: B.id, receiverId: A.id });

  // Equal splits the web sends unrounded; the server must round to paise and keep the exact total.
  const g3 = await createGroup(A, `lc-legacy-eq-${RUN}`);
  await addMembers(A, g3, [B, C]);
  const third = 100 / 3;
  const eq = await post(A, `/api/groups/${g3}/expenses`, {
    amount: 100, description: `lc-eq-${RUN}`,
    splits: [{ userId: A.id, amount: third }, { userId: B.id, amount: third }, { userId: C.id, amount: third }],
  });
  const eqSplits = eq.json?.id ? sql(`select coalesce(sum(amount),0) || '|' || count(*) filter (where abs(amount*100 - round((amount*100)::numeric)::float8) > 1e-6) from "ExpenseSplit" where "expenseId"=${q(eq.json.id)}`) : "";
  const [eqSum, eqUnrounded] = eqSplits.split("|").map(Number);
  check("legacy expense with unrounded equal splits (100/3 x3) -> 201", eq.status === 201, show(eq));
  check("legacy expense unrounded equal splits are stored rounded to paise and sum exactly to 100",
    Math.abs(eqSum - 100) < 1e-6 && eqUnrounded === 0, `sum=${eqSum} unroundedRows=${eqUnrounded}`);
  const fallback = await post(A, `/api/groups/${g3}/expenses`, { amount: 100, description: `lc-eqfb-${RUN}` });
  const fb = fallback.json?.id ? sql(`select string_agg(amount::text, ',' order by amount desc) from "ExpenseSplit" where "expenseId"=${q(fallback.json.id)}`) : "";
  check("legacy expense without splits -> 201 with equal fallback splits 33.34,33.33,33.33",
    fallback.status === 201 && fb === "33.34,33.33,33.33", `${show(fallback)} splits=${fb}`);

  const badCount = () => num(`select count(*) from "Expense" where "groupId"=${q(g)}`);
  const before = badCount();
  const nan = await post(A, `/api/groups/${g}/expenses`, { amount: 10, description: "lc-nan", splits: [{ userId: A.id, amount: "abc" }, { userId: B.id, amount: 10 }] });
  check("legacy expense NaN split -> 400 (not 500)", loose(nan, 400), show(nan));
  const neg = await post(A, `/api/groups/${g}/expenses`, { amount: 10, description: "lc-neg", splits: [{ userId: A.id, amount: 20 }, { userId: B.id, amount: -10 }] });
  check("legacy expense negative split -> 400", loose(neg, 400), show(neg));
  const dup = await post(A, `/api/groups/${g}/expenses`, { amount: 10, description: "lc-dup", splits: [{ userId: B.id, amount: 5 }, { userId: B.id, amount: 5 }] });
  check("legacy expense duplicate split user -> 400 'A participant can only appear once'",
    errIs(dup, 400, "A participant can only appear once"), show(dup));
  const boolAmt = await post(A, `/api/groups/${g}/expenses`, { amount: true, description: "lc-bool" });
  check("legacy expense amount true -> 400", loose(boolAmt, 400), show(boolAmt));
  const longDesc = await post(A, `/api/groups/${g}/expenses`, { amount: 10, description: "x".repeat(5000) });
  check("legacy expense 5000-char description -> 400", loose(longDesc, 400), show(longDesc));
  const formerSplit = await post(A, `/api/groups/${g}/expenses`, { amount: 10, description: "lc-stranger", splits: [{ userId: X.id, amount: 10 }] });
  check("legacy expense split for a non-member -> 400", loose(formerSplit, 400), show(formerSplit));
  check("rejected legacy expense bodies stored no rows", badCount() === before, `before=${before} after=${badCount()}`);

  const setCount = () => num(`select count(*) from "Settlement" where "groupId"=${q(g)}`);
  const sBefore = setCount();
  const abc = await post(A, `/api/groups/${g}/settlements`, { amount: "5abc", payerId: A.id, receiverId: B.id });
  check("legacy settlement amount '5abc' -> 400", loose(abc, 400), show(abc));
  const tiny = await post(A, `/api/groups/${g}/settlements`, { amount: 0.001, payerId: A.id, receiverId: B.id });
  check("legacy settlement amount 0.001 -> 400 'Amount must be greater than 0'", errIs(tiny, 400, "Amount must be greater than 0"), show(tiny));
  const huge = await post(A, `/api/groups/${g}/settlements`, { amount: 100_000_000.01, payerId: A.id, receiverId: B.id });
  check("legacy settlement amount over MONEY_MAX -> 400 'Amount is too large'", errIs(huge, 400, "Amount is too large"), show(huge));
  check("rejected legacy settlement bodies stored no rows", setCount() === sBefore, `before=${sBefore} after=${setCount()}`);

  // Same input on the legacy and main route pairs must get the same answer.
  const parity = [
    ["expense amount 0", "expenses", { amount: 0, description: "lc-zero" }],
    ["expense missing description", "expenses", { amount: 10 }],
    ["expense amount '100abc'", "expenses", { amount: "100abc", description: "lc-abc" }],
    ["expense split sum mismatch", "expenses", { amount: 10, description: "lc-sum", splits: [{ userId: A.id, amount: 3 }, { userId: B.id, amount: 3 }] }],
    ["settlement amount 0", "settlements", { amount: 0, payerId: A.id, receiverId: B.id }],
    ["settlement missing receiverId", "settlements", { amount: 5, payerId: A.id }],
    ["settlement payer == receiver", "settlements", { amount: 5, payerId: A.id, receiverId: A.id }],
  ];
  for (const [label, kind, body] of parity) {
    const legacy = await post(A, `/api/groups/${g}/${kind}`, body);
    const main = await post(A, `/api/${kind}`, { ...body, groupId: g });
    check(`legacy vs main ${label}: both 400 with the same message`,
      legacy.status === 400 && main.status === 400 && legacy.json?.message === main.json?.message,
      `legacy=${show(legacy)} main=${show(main)}`);
  }

  const outsiderExisting = await post(X, `/api/groups/${g}/expenses`, { amount: 5, description: "lc-x" });
  const outsiderMissing = await post(X, `/api/groups/${MISSING_GROUP}/expenses`, { amount: 5, description: "lc-x" });
  check("legacy expense POST by non-member: existing and missing group get the same 403/404",
    outsiderExisting.status === outsiderMissing.status && [403, 404].includes(outsiderExisting.status),
    `${show(outsiderExisting)} | ${show(outsiderMissing)}`);

  // Idempotency (decision 4) on both legacy create routes.
  const idemDesc = `lc-idem-${RUN}`;
  const key = `lc-${RUN}-${randomUUID()}`;
  const idemBody = { amount: 12, description: idemDesc, splits: [{ userId: B.id, amount: 12 }] };
  const i1 = await post(A, `/api/groups/${g}/expenses`, idemBody, { "Idempotency-Key": key });
  const i2 = await post(A, `/api/groups/${g}/expenses`, idemBody, { "Idempotency-Key": key });
  const idemRows = num(`select count(*) from "Expense" where "groupId"=${q(g)} and description=${q(idemDesc)}`);
  check("legacy expense same Idempotency-Key twice -> 201 then replayed 201 with same id, header Idempotent-Replayed: true, 1 row",
    i1.status === 201 && i2.status === 201 && i2.json?.id === i1.json?.id && i2.headers.get("idempotent-replayed") === "true" && idemRows === 1,
    `${i1.status}/${i2.status} replayed=${i2.headers.get("idempotent-replayed")} rows=${idemRows}`);
  const i3 = await post(A, `/api/groups/${g}/expenses`, { ...idemBody, amount: 13, splits: [{ userId: B.id, amount: 13 }] }, { "Idempotency-Key": key });
  check("legacy expense reused Idempotency-Key with a different body -> 422 IDEMPOTENCY_KEY_REUSED",
    errIs(i3, 422, "Idempotency-Key was already used for a different request", "IDEMPOTENCY_KEY_REUSED"), show(i3));
  const badKey = await post(A, `/api/groups/${g}/expenses`, idemBody, { "Idempotency-Key": "short" });
  check("legacy expense invalid Idempotency-Key -> 400 'Invalid Idempotency-Key'", errIs(badKey, 400, "Invalid Idempotency-Key"), show(badKey));

  const raceKey = `lc-${RUN}-${randomUUID()}`;
  const raceDesc = `lc-idem-race-${RUN}`;
  const raced = await Promise.all(Array.from({ length: 6 }, () =>
    post(A, `/api/groups/${g}/expenses`, { amount: 7, description: raceDesc, splits: [{ userId: B.id, amount: 7 }] }, { "Idempotency-Key": raceKey })));
  const raceRows = num(`select count(*) from "Expense" where "groupId"=${q(g)} and description=${q(raceDesc)}`);
  check("6 concurrent legacy expense POSTs with one Idempotency-Key -> 1 row, only 201/409, never 500",
    raceRows === 1 && raced.every((x) => x.status === 201 || x.status === 409) && raced.some((x) => x.status === 201),
    `rows=${raceRows} statuses=${raced.map((x) => x.status).join(",")}`);

  const sKey = `lc-${RUN}-${randomUUID()}`;
  const sRaced = await Promise.all(Array.from({ length: 6 }, () =>
    post(B, `/api/groups/${g}/settlements`, { amount: 4.25, payerId: B.id, receiverId: A.id }, { "Idempotency-Key": sKey })));
  const sRows = num(`select count(*) from "Settlement" where "groupId"=${q(g)} and amount = 4.25`);
  check("6 concurrent legacy settlement POSTs with one Idempotency-Key -> 1 row, only 201/409, never 500",
    sRows === 1 && sRaced.every((x) => x.status === 201 || x.status === 409) && sRaced.some((x) => x.status === 201),
    `rows=${sRows} statuses=${sRaced.map((x) => x.status).join(",")}`);
}

// q7-simplified-exit-deadlock, decision 6
async function simplifiedExit() {
  {
    const { A, B, C, g } = await cycleGroup("sxl", true);
    const dB = await detail(B, g);
    check("simplify ON cycle: B's detail shows no debts (B is settled in the simplified view)",
      dB.status === 200 && (dB.json?.debts ?? []).length === 0, JSON.stringify(dB.json?.debts));
    const lv = await leave(B, g);
    check("simplify ON: B with net 0 but pairwise residue leaves -> 200", lv.status === 200, show(lv));
    check("simplify ON: after leave B's GroupMember row is gone and one MEMBER_LEFT activity exists",
      !isMember(g, B.id) && num(`select count(*) from "Activity" where "groupId"=${q(g)} and type='MEMBER_LEFT' and "userId"=${q(B.id)}`) === 1);
    const dA = await detail(A, g);
    check("after B's net-zero exit A's detail still shows C owes A 100 (full ledger)",
      transferKey(dA.json?.groupDebts) === `${C.id}>${A.id}:10000` && debtKey(dA.json?.debts) === `${C.id}:10000`,
      `groupDebts=${JSON.stringify(dA.json?.groupDebts)} debts=${JSON.stringify(dA.json?.debts)}`);
    const dC = await detail(C, g);
    check("after B's net-zero exit C's detail shows C owes A 100", debtKey(dC.json?.debts) === `${A.id}:-10000`, JSON.stringify(dC.json?.debts));
    check("after B's net-zero exit B is not in members and no debt row names B",
      !(dA.json?.members ?? []).some((m) => m.userId === B.id) && !JSON.stringify(dA.json?.groupDebts ?? []).includes(B.id));
  }
  {
    const { A, B, g } = await cycleGroup("sxr", true);
    const rm = await removeMember(A, g, B.id);
    check("simplify ON: admin removes B with net 0 but pairwise residue -> 200", rm.status === 200 && !isMember(g, B.id), show(rm));
  }
  {
    const { A, B, C, g } = await cycleGroup("sxd", true);
    const st = await settle(C, g, 100, C.id, A.id);
    check("simplify ON deadlock: C records the suggested transfer C->A 100 -> 201", st.status === 201, show(st));
    const views = await Promise.all([A, B, C].map((u) => detail(u, g)));
    check("simplify ON deadlock: after the suggested transfer A, B and C all see no debts and no transfers",
      views.every((v) => (v.json?.debts ?? []).length === 0 && (v.json?.groupDebts ?? []).length === 0),
      views.map((v) => JSON.stringify(v.json?.groupDebts)).join(" | "));
    const lv = await leave(B, g);
    check("simplify ON deadlock: B can leave after everyone followed the suggested transfers -> 200", lv.status === 200, show(lv));
  }
  {
    const [A, B] = await users(2, "sxn");
    const g = await createGroup(A, `lc-sxn-${RUN}`);
    await addMembers(A, g, [B]);
    await setSimplify(A, g, true);
    await expense(A, g, 100, [{ userId: B.id, amount: 100 }]);
    const lv = await leave(B, g);
    check("simplify ON: B with net -100 leave -> 400 with the existing message", errIs(lv, 400, UNSETTLED_LEAVE, "MEMBER_UNSETTLED") && isMember(g, B.id), show(lv));
    const rm = await removeMember(A, g, B.id);
    check("simplify ON: removing B with net -100 -> 400 with the existing message", errIs(rm, 400, UNSETTLED_REMOVE, "MEMBER_UNSETTLED") && isMember(g, B.id), show(rm));
  }
  {
    // A guest's net is 0 but it owes A and B owes it.
    const [A, B] = await users(2, "sxg");
    const g = await createGroup(A, `lc-sxg-${RUN}`);
    await addMembers(A, g, [B]);
    await setSimplify(A, g, true);
    const G = await addGuest(A, g, "Cycle Guest");
    const e1 = await expense(A, g, 50, [{ userId: G, amount: 50 }], { paidById: A.id });
    const e2 = await expense(A, g, 50, [{ userId: B.id, amount: 50 }], { paidById: G });
    check("simplify ON guest setup: guest-split and guest-paid expenses -> 201", e1.status === 201 && e2.status === 201, `${show(e1)} | ${show(e2)}`);
    const rm = await removeMember(A, g, G);
    check("simplify ON: removing a guest with net 0 but pairwise residue -> 200", rm.status === 200 && !isMember(g, G), show(rm));
    const off = await setSimplify(A, g, false);
    check("removed guest has pairwise residue: simplify OFF -> 409 FORMER_MEMBER_BALANCES",
      errIs(off, 409, FORMER_BALANCES, "FORMER_MEMBER_BALANCES") && simplifyOf(g) === "t", show(off));
  }
}

// decision 6 (pairwise mode keeps today's rule), rounding tolerance
async function pairwiseExit() {
  {
    const { A, B, g } = await cycleGroup("pxc", false);
    const lv = await leave(B, g);
    check("simplify OFF: B with pairwise residue leave -> 400 with the existing message", errIs(lv, 400, UNSETTLED_LEAVE, "MEMBER_UNSETTLED") && isMember(g, B.id), show(lv));
    const rm = await removeMember(A, g, B.id);
    check("simplify OFF: removing B with pairwise residue -> 400 with the existing message", errIs(rm, 400, UNSETTLED_REMOVE, "MEMBER_UNSETTLED") && isMember(g, B.id), show(rm));
  }
  {
    const [A, B] = await users(2, "pxg");
    const g = await createGroup(A, `lc-pxg-${RUN}`);
    await addMembers(A, g, [B]);
    const G = await addGuest(A, g, "Pair Guest");
    await expense(A, g, 50, [{ userId: G, amount: 50 }], { paidById: A.id });
    await expense(A, g, 50, [{ userId: B.id, amount: 50 }], { paidById: G });
    const rm = await removeMember(A, g, G);
    check("simplify OFF: removing a guest with net 0 but pairwise residue -> 400 with the existing message",
      errIs(rm, 400, UNSETTLED_REMOVE, "MEMBER_UNSETTLED") && isMember(g, G), show(rm));
  }
  {
    const [A, B, C] = await users(3, "pxr");
    const g = await createGroup(A, `lc-pxr-${RUN}`);
    await addMembers(A, g, [B, C]);
    const third = 100 / 3;
    const e = await expense(A, g, 100, [{ userId: A.id, amount: third }, { userId: B.id, amount: third }, { userId: C.id, amount: third }]);
    const owed = (await detail(B, g)).json?.debts?.find((d) => d.userId === A.id)?.amount;
    const st = await settle(B, g, Math.round(Math.abs(owed ?? 0) * 100) / 100, B.id, A.id);
    const lv = await leave(B, g);
    check("simplify OFF: B settles the shown share of an unrounded 100/3 split and leaves -> 200 (sub-paisa tolerance)",
      e.status === 201 && st.status === 201 && lv.status === 200, `owed=${owed} ${show(e)} | ${show(st)} | ${show(lv)}`);
  }
}

// q7-balances-current-members-only: former-member rows, full-ledger nets
async function fullLedgerBalances() {
  {
    const [A, B, C] = await users(3, "flp");
    const upi = `lcformer${RUN}@upi`;
    sql(`update "User" set "upiId"=${q(upi)} where id=${q(B.id)}`);
    const g = await createGroup(A, `lc-flp-${RUN}`);
    await addMembers(A, g, [B, C]);
    await expense(A, g, 100, [{ userId: B.id, amount: 100 }]);
    dropMembership(g, B.id);
    await bust(g, [A, B, C]);
    const dA = await detail(A, g);
    const row = (dA.json?.debts ?? []).find((d) => d.userId === B.id);
    check("pairwise: A's detail keeps the former member's debt row (B owes 100) with isFormerMember true",
      near(row?.amount, 100) && row?.isFormerMember === true && typeof row?.name === "string" && row.name !== "Unknown User",
      JSON.stringify(dA.json?.debts));
    const gRow = (dA.json?.groupDebts ?? []).find((d) => d.fromUserId === B.id && d.toUserId === A.id);
    check("pairwise: A's groupDebts keeps B->A 100 with isFormerMember true", near(gRow?.amount, 100) && gRow?.isFormerMember === true,
      JSON.stringify(dA.json?.groupDebts));
    check("former member B is not in members", dA.status === 200 && !(dA.json?.members ?? []).some((m) => m.userId === B.id));
    check("former member's UPI ID never appears in the group detail", dA.status === 200 && !dA.text.includes(upi));
    const lA = await listEntry(A, g);
    const lRow = (lA?.debts ?? []).find((d) => d.userId === B.id);
    check("pairwise: A's list entry has yourBalance 100 and the B row with isFormerMember true",
      near(lA?.yourBalance, 100) && near(lRow?.amount, 100) && lRow?.isFormerMember === true, JSON.stringify(lA));
    const dB = await detail(B, g);
    check("former member B GET group detail -> 403", dB.status === 403, show(dB));

    const same = await setSimplify(A, g, false);
    check("simplify already OFF: PUT simplifyDebts false (same value) with former residue -> 200", same.status === 200, show(same));
    const on = await setSimplify(A, g, true);
    check("turning simplify ON with former-member residue -> 200", on.status === 200 && simplifyOf(g) === "t", show(on));
    const dA2 = await detail(A, g);
    const sRow = (dA2.json?.groupDebts ?? []).find((d) => d.fromUserId === B.id && d.toUserId === A.id);
    check("simplified: A's groupDebts keeps B->A 100 with isFormerMember true", near(sRow?.amount, 100) && sRow?.isFormerMember === true,
      JSON.stringify(dA2.json?.groupDebts));
    const off = await setSimplify(A, g, false);
    check("former member owes 100: simplify OFF -> 409 FORMER_MEMBER_BALANCES, flag stays true",
      errIs(off, 409, FORMER_BALANCES, "FORMER_MEMBER_BALANCES") && simplifyOf(g) === "t", show(off));
    const dl = await del(A, `/api/groups/${g}`);
    check("former member owes 100: group DELETE -> 409 GROUP_UNSETTLED, group kept",
      errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED") && groupExists(g), show(dl));
  }
  {
    const { A, B, C, g } = await cycleGroup("fln", true);
    dropMembership(g, B.id);
    await bust(g, [A, B, C]);
    const dA = await detail(A, g);
    check("net-zero former member, nobody settled: A's simplified view still shows exactly C->A 100",
      transferKey(dA.json?.groupDebts) === `${C.id}>${A.id}:10000`, JSON.stringify(dA.json?.groupDebts));
    const dC = await detail(C, g);
    check("net-zero former member, nobody settled: C's debts show C owes A 100", debtKey(dC.json?.debts) === `${A.id}:-10000`, JSON.stringify(dC.json?.debts));
  }
  {
    const { A, B, C, g } = await cycleGroup("fls", true);
    await settle(C, g, 100, C.id, A.id);
    dropMembership(g, B.id);
    await bust(g, [A, B, C]);
    const [dA, dC] = await Promise.all([detail(A, g), detail(C, g)]);
    check("net-zero former member after the suggested transfer: A and C see no debts and no transfers",
      [dA, dC].every((d) => d.status === 200 && (d.json?.debts ?? []).length === 0 && (d.json?.groupDebts ?? []).length === 0),
      `A=${JSON.stringify(dA.json?.groupDebts)} C=${JSON.stringify(dC.json?.groupDebts)}`);
  }
}

// q7-list-simplified-wrong-counterparty
async function listCounterparty() {
  const { A, B, C, g } = await cycleGroup("lcp", true);
  for (const [n, u] of [["A", A], ["B", B], ["C", C]]) {
    const [d, l] = await Promise.all([detail(u, g), listEntry(u, g)]);
    check(`simplified list debts for ${n} match the group detail debts`,
      d.status === 200 && l !== undefined && debtKey(l.debts) === debtKey(d.json?.debts),
      `list=${JSON.stringify(l?.debts)} detail=${JSON.stringify(d.json?.debts)}`);
  }
  const lA = await listEntry(A, g);
  check("simplified list as A names C (owes 100), not B", debtKey(lA?.debts) === `${C.id}:10000`, JSON.stringify(lA?.debts));
  const lC = await listEntry(C, g);
  check("simplified list as C names A (C owes 100), not B", debtKey(lC?.debts) === `${A.id}:-10000`, JSON.stringify(lC?.debts));
  check("simplified list yourBalance: A +100, C -100", near(lA?.yourBalance, 100) && near(lC?.yourBalance, -100),
    `A=${lA?.yourBalance} C=${lC?.yourBalance}`);
  await put(A, `/api/groups/${g}`, { isArchived: true });
  const aA = await listEntry(A, g, true);
  check("archived simplified list as A names C (owes 100)", debtKey(aA?.debts) === `${C.id}:10000`, JSON.stringify(aA?.debts));
}

// decision 7 + leave/toggle race
async function simplifyToggle() {
  {
    const { A, B, g } = await cycleGroup("tgb", true);
    await leave(B, g);
    const before = num(`select count(*) from "Activity" where "groupId"=${q(g)} and type='GROUP_SIMPLIFICATION_UPDATED'`);
    const off = await setSimplify(A, g, false);
    check("B left with pairwise residue: simplify OFF -> 409 FORMER_MEMBER_BALANCES",
      errIs(off, 409, FORMER_BALANCES, "FORMER_MEMBER_BALANCES"), show(off));
    check("blocked simplify OFF leaves the flag true and logs no GROUP_SIMPLIFICATION_UPDATED",
      simplifyOf(g) === "t" && num(`select count(*) from "Activity" where "groupId"=${q(g)} and type='GROUP_SIMPLIFICATION_UPDATED'`) === before);
    const same = await setSimplify(A, g, true);
    check("simplify already ON: PUT simplifyDebts true with former residue -> 200", same.status === 200, show(same));
    const dl1 = await del(A, `/api/groups/${g}`);
    check("C still owes A 100 (net): DELETE -> 409 GROUP_UNSETTLED", errIs(dl1, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED") && groupExists(g), show(dl1));
  }
  {
    const { A, B, C, g } = await cycleGroup("tgz", true);
    await settle(C, g, 100, C.id, A.id);
    dropMembership(g, B.id);
    await bust(g, [A, B, C]);
    const off2 = await setSimplify(A, g, false);
    check("all nets 0 but former member B keeps pairwise residue: simplify OFF still -> 409",
      errIs(off2, 409, FORMER_BALANCES, "FORMER_MEMBER_BALANCES"), show(off2));
    const dl2 = await del(A, `/api/groups/${g}`);
    check("all nets 0 (only a former member's pairwise cycle left): DELETE -> 200 and group gone", dl2.status === 200 && !groupExists(g), show(dl2));
  }
  {
    const [A, B] = await users(2, "tga");
    const g = await createGroup(A, `lc-tga-${RUN}`);
    await addMembers(A, g, [B]);
    await setSimplify(A, g, true);
    await expense(A, g, 100, [{ userId: B.id, amount: 100 }]);
    await settle(B, g, 100, B.id, A.id);
    const lv = await leave(B, g);
    const off = await setSimplify(A, g, false);
    check("former member fully settled pairwise: simplify OFF -> 200 and flag false",
      lv.status === 200 && off.status === 200 && simplifyOf(g) === "f", `${show(lv)} | ${show(off)}`);
  }
  {
    const [A, B] = await users(2, "tgn");
    const g = await createGroup(A, `lc-tgn-${RUN}`);
    await addMembers(A, g, [B]);
    await setSimplify(A, g, true);
    await expense(A, g, 100, [{ userId: B.id, amount: 100 }]);
    const off = await setSimplify(A, g, false);
    check("no former members (current members owe each other): simplify OFF -> 200", off.status === 200 && simplifyOf(g) === "f", show(off));
  }
  {
    const results = [];
    for (let i = 0; i < 6; i++) {
      const { A, B, g } = await cycleGroup(`tgr${i}x`, true);
      const [lv, off] = await Promise.all([leave(B, g), setSimplify(A, g, false)]);
      results.push({ lv: lv.status, off: off.status, left: !isMember(g, B.id), simplify: simplifyOf(g) });
    }
    check("6x race B leave vs simplify OFF: never 500", results.every((r) => r.lv < 500 && r.off < 500), JSON.stringify(results));
    check("6x race B leave vs simplify OFF: never ends with B gone and simplify OFF",
      results.every((r) => !(r.left && r.simplify === "f")), JSON.stringify(results));
    check("6x race B leave vs simplify OFF: exactly one of the two succeeds each time",
      results.every((r) => (r.lv === 200) !== (r.off === 200)), JSON.stringify(results));
  }
}

// departed-member-ledger-edits, decision 5
async function formerMemberExpenses() {
  const [A, B, C, X] = await users(4, "fme");
  const g = await createGroup(A, `lc-fme-${RUN}`);
  await addMembers(A, g, [B, C]);
  const e1 = await expense(A, g, 100, [{ userId: B.id, amount: 100 }]);
  const e2 = await expense(A, g, 60, [{ userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }]);
  const e3 = await expense(A, g, 40, [{ userId: C.id, amount: 40 }]);
  const e4 = await expense(B, g, 20, [{ userId: A.id, amount: 20 }], { paidById: B.id });
  await settle(B, g, 110, B.id, A.id);
  const lv = await leave(B, g);
  check("former-member setup: four expenses created and settled B leaves -> 200",
    [e1, e2, e3, e4].every((e) => e.status === 201) && lv.status === 200, show(lv));
  const splitsOf = (id) => sql(`select string_agg("userId" || ':' || amount, ',' order by "userId") from "ExpenseSplit" where "expenseId"=${q(id)}`);
  const e2Before = splitsOf(e2.json.id);

  const same = await put(A, `/api/expenses/${e2.json.id}`, { amount: 60, description: "lc-e2", paidById: A.id, splits: [{ userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }] });
  check("PUT expense with a former member's split unchanged -> 409 EXPENSE_HAS_FORMER_MEMBER",
    errIs(same, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER"), show(same));
  const drop = await put(A, `/api/expenses/${e2.json.id}`, { amount: 30, description: "lc-e2", paidById: A.id, splits: [{ userId: C.id, amount: 30 }] });
  check("PUT dropping a former member's split -> 409 EXPENSE_HAS_FORMER_MEMBER",
    errIs(drop, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER"), show(drop));
  check("rejected PUTs left the stored splits and amount unchanged",
    splitsOf(e2.json.id) === e2Before && num(`select amount from "Expense" where id=${q(e2.json.id)}`) === 60, splitsOf(e2.json.id));
  const d1 = await del(A, `/api/expenses/${e1.json.id}`);
  check("DELETE expense with a former member's split -> 409 EXPENSE_HAS_FORMER_MEMBER, row kept",
    errIs(d1, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER") && num(`select count(*) from "Expense" where id=${q(e1.json.id)}`) === 1, show(d1));
  const p4 = await put(A, `/api/expenses/${e4.json.id}`, { amount: 20, description: "lc-e4", paidById: B.id, splits: [{ userId: A.id, amount: 20 }] });
  check("PUT expense paid by a former member -> 409 EXPENSE_HAS_FORMER_MEMBER", errIs(p4, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER"), show(p4));
  const p4b = await put(A, `/api/expenses/${e4.json.id}`, { amount: 20, description: "lc-e4", paidById: A.id, splits: [{ userId: C.id, amount: 20 }] });
  check("PUT moving a former member's paid expense to a current payer -> 409", errIs(p4b, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER"), show(p4b));
  const d4c = await del(C, `/api/expenses/${e4.json.id}`);
  check("DELETE expense added and paid by a former member, by a non-admin member -> 403 EXPENSE_NOT_YOURS",
    errIs(d4c, 403, "Only the person who added this expense can change it", "EXPENSE_NOT_YOURS"), show(d4c));
  // B (adder and payer) has left, so only an admin may manage e4; the former-member guard then refuses.
  const d4 = await del(A, `/api/expenses/${e4.json.id}`);
  check("DELETE expense paid by a former member, by an admin -> 409, row kept",
    errIs(d4, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER") && num(`select count(*) from "Expense" where id=${q(e4.json.id)}`) === 1, show(d4));
  const addB = await put(A, `/api/expenses/${e3.json.id}`, { amount: 40, description: "lc-e3", paidById: A.id, splits: [{ userId: B.id, amount: 20 }, { userId: C.id, amount: 20 }] });
  check("PUT adding a former member to a current-members expense -> 409 EXPENSE_HAS_FORMER_MEMBER",
    errIs(addB, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER"), show(addB));
  const addX = await put(A, `/api/expenses/${e3.json.id}`, { amount: 40, description: "lc-e3", paidById: A.id, splits: [{ userId: X.id, amount: 40 }] });
  check("PUT adding a never-member split -> 400", loose(addX, 400), show(addX));
  const bSplits = () => num(`select count(*) from "Expense" e join "ExpenseSplit" s on s."expenseId"=e.id where e."groupId"=${q(g)} and s."userId"=${q(B.id)}`);
  const bSplitsBefore = bSplits();
  const createB = await expense(A, g, 10, [{ userId: B.id, amount: 10 }]);
  check("POST group expense with a former member's split -> 400, not stored",
    loose(createB, 400) && bSplits() === bSplitsBefore, show(createB));

  const notAdder = await put(C, `/api/expenses/${e3.json.id}`, { amount: 44, description: "lc-e3-edited", paidById: A.id, splits: [{ userId: C.id, amount: 44 }] });
  check("PUT expense among current members by a member who did not add it -> 403 EXPENSE_NOT_YOURS, amount kept",
    errIs(notAdder, 403, "Only the person who added this expense can change it", "EXPENSE_NOT_YOURS") &&
      num(`select amount from "Expense" where id=${q(e3.json.id)}`) === 40, show(notAdder));
  const ok = await put(A, `/api/expenses/${e3.json.id}`, { amount: 44, description: "lc-e3-edited", paidById: A.id, splits: [{ userId: C.id, amount: 44 }] });
  check("PUT expense among current members by its adder -> 200 with new amount stored",
    ok.status === 200 && num(`select amount from "Expense" where id=${q(e3.json.id)}`) === 44, show(ok));
  const deletedActs = () => num(`select count(*) from "Activity" where "groupId"=${q(g)} and type='EXPENSE_DELETED'`);
  const actsBefore = deletedActs();
  const okDel = await del(A, `/api/expenses/${e3.json.id}`);
  check("DELETE expense among current members by its adder -> 200, row gone, exactly one new EXPENSE_DELETED activity",
    okDel.status === 200 && num(`select count(*) from "Expense" where id=${q(e3.json.id)}`) === 0 && deletedActs() === actsBefore + 1, show(okDel));

  // Removed guest counts as a former member too.
  const G = await addGuest(A, g, "Gone Guest");
  const e5 = await expense(A, g, 50, [{ userId: G, amount: 50 }]);
  await settle(A, g, 50, G, A.id);
  const rmG = await removeMember(A, g, G);
  check("settled guest removed -> 200", e5.status === 201 && rmG.status === 200, show(rmG));
  const p5 = await put(A, `/api/expenses/${e5.json.id}`, { amount: 50, description: "lc-e5", paidById: A.id, splits: [{ userId: G, amount: 50 }] });
  check("PUT expense with a removed guest's split -> 409 EXPENSE_HAS_FORMER_MEMBER", errIs(p5, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER"), show(p5));
  const d5 = await del(A, `/api/expenses/${e5.json.id}`);
  check("DELETE expense with a removed guest's split -> 409, row kept",
    errIs(d5, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER") && num(`select count(*) from "Expense" where id=${q(e5.json.id)}`) === 1, show(d5));

  // Former member built directly (membership row deleted).
  const [D] = await users(1, "fmd");
  await addMembers(A, g, [D]);
  const e6 = await expense(A, g, 30, [{ userId: D.id, amount: 30 }]);
  dropMembership(g, D.id);
  const p6 = await put(A, `/api/expenses/${e6.json.id}`, { amount: 30, description: "lc-e6", paidById: A.id, splits: [{ userId: C.id, amount: 30 }] });
  const d6 = await del(A, `/api/expenses/${e6.json.id}`);
  check("expense involving a member whose row was deleted: PUT and DELETE -> 409 EXPENSE_HAS_FORMER_MEMBER",
    errIs(p6, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER") && errIs(d6, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER"),
    `${show(p6)} | ${show(d6)}`);
}

// q8-delete-no-unsettled-guard
async function groupDeleteGuard() {
  {
    const [A, B] = await users(2, "dgb");
    const g = await createGroup(A, `lc-dgb-${RUN}`);
    await addMembers(A, g, [B]);
    const e = await expense(A, g, 100, [{ userId: B.id, amount: 100 }]);
    const nonAdmin = await del(B, `/api/groups/${g}`);
    check("non-admin member DELETE -> 403, group kept", nonAdmin.status === 403 && groupExists(g), show(nonAdmin));
    const sub = await subscribe([`group:${g}`, `user:${B.id}`]);
    const dl = await del(A, `/api/groups/${g}`);
    await sleep(500);
    await sub.close();
    check("DELETE group while B owes A 100 -> 409 GROUP_UNSETTLED with the decided message",
      errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED"), show(dl));
    check("blocked DELETE kept the group, membership, expense and splits",
      groupExists(g) && num(`select count(*) from "GroupMember" where "groupId"=${q(g)}`) === 2 &&
        num(`select count(*) from "ExpenseSplit" where "expenseId"=${q(e.json?.id ?? "")}`) === 1);
    check("blocked DELETE published no GROUP_DELETED", !sub.got.some((m) => m.data?.type === "GROUP_DELETED"), JSON.stringify(sub.got));
  }
  {
    const [A] = await users(1, "dgg");
    const g = await createGroup(A, `lc-dgg-${RUN}`);
    const G = await addGuest(A, g, "Owing Guest");
    await expense(A, g, 60, [{ userId: A.id, amount: 30 }, { userId: G, amount: 30 }]);
    const dl = await del(A, `/api/groups/${g}`);
    check("DELETE group while a guest owes 30 -> 409 GROUP_UNSETTLED", errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED"), show(dl));
    check("blocked DELETE kept the guest user row and the expense",
      groupExists(g) && num(`select count(*) from "User" where id=${q(G)}`) === 1 && num(`select count(*) from "Expense" where "groupId"=${q(g)}`) === 1);
  }
  {
    const [A] = await users(1, "dgr");
    const g = await createGroup(A, `lc-dgr-${RUN}`);
    const G = await addGuest(A, g, "Dropped Guest");
    await expense(A, g, 40, [{ userId: G, amount: 40 }]);
    dropMembership(g, G);
    const dl = await del(A, `/api/groups/${g}`);
    check("DELETE group while a removed guest still owes 40 -> 409 GROUP_UNSETTLED", errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED") && groupExists(g), show(dl));
  }
  {
    const [A, B] = await users(2, "dga");
    const g = await createGroup(A, `lc-dga-${RUN}`);
    await addMembers(A, g, [B]);
    await expense(A, g, 100, [{ userId: B.id, amount: 100 }]);
    await put(A, `/api/groups/${g}`, { isArchived: true });
    const dl = await del(A, `/api/groups/${g}`);
    check("DELETE archived group with unsettled balances -> 409 GROUP_UNSETTLED", errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED") && groupExists(g), show(dl));
  }
}

// q8 delete success path + q8-delete-no-realtime-event
async function groupDeleteSuccess() {
  {
    const [A, B] = await users(2, "dsg");
    const g = await createGroup(A, `lc-dsg-${RUN}`);
    await addMembers(A, g, [B]);
    const G1 = await addGuest(A, g, "Settled Guest");
    const G2 = await addGuest(A, g, "Removed Guest");
    const x1 = await expense(A, g, 90, [{ userId: A.id, amount: 30 }, { userId: B.id, amount: 30 }, { userId: G1, amount: 30 }]);
    const x2 = await expense(A, g, 20, [{ userId: A.id, amount: 20 }], { paidById: G1 });
    const x3 = await expense(A, g, 50, [{ userId: G2, amount: 50 }]);
    const s1 = await settle(B, g, 30, B.id, A.id);
    const s2 = await settle(A, g, 10, G1, A.id);
    const s3 = await settle(A, g, 50, G2, A.id);
    const rm = await removeMember(A, g, G2);
    check("settled-group setup: expenses, settlements and guest removal succeed",
      [x1, x2, x3, s1, s2, s3].every((r) => r.status === 201) && rm.status === 200,
      [x1, x2, x3, s1, s2, s3, rm].map((r) => r.status).join(","));
    const expenseIds = [x1, x2, x3].map((r) => q(r.json?.id ?? "")).join(",");
    await Promise.all([detail(A, g), detail(B, g), listEntry(A, g), listEntry(B, g)]);
    const r = await redis();
    check("delete setup: detail and list caches populated for A and B",
      (await r.exists([`group:${g}:${A.id}`, `group:${g}:${B.id}`, `groups:${A.id}:active`, `groups:${B.id}:active`])) === 4);
    const sub = await subscribe([`group:${g}`, `user:${A.id}`, `user:${B.id}`]);
    const rename = await put(A, `/api/groups/${g}`, { name: `lc-dsg-renamed-${RUN}` });
    await sleep(300);
    check("subscriber sanity: a rename's GROUP_UPDATED arrives on group:<gid>",
      rename.status === 200 && sub.got.some((m) => m.channel === `group:${g}` && m.data?.type === "GROUP_UPDATED"), JSON.stringify(sub.got));
    sub.watchGroup(g);
    const dl = await del(A, `/api/groups/${g}`);
    await sleep(800);
    await sub.close();
    check("DELETE settled group with current and removed guests -> 200", dl.status === 200, show(dl));
    check("deleted group: Group, GroupMember, Expense, ExpenseSplit, Settlement and Activity rows are gone",
      !groupExists(g) &&
        num(`select count(*) from "GroupMember" where "groupId"=${q(g)}`) === 0 &&
        num(`select count(*) from "Expense" where id in (${expenseIds})`) === 0 &&
        num(`select count(*) from "ExpenseSplit" where "expenseId" in (${expenseIds})`) === 0 &&
        num(`select count(*) from "Settlement" where id in (${[s1, s2, s3].map((s) => q(s.json?.id ?? "")).join(",")})`) === 0 &&
        num(`select count(*) from "Activity" where "groupId"=${q(g)}`) === 0);
    check("deleted group: current and removed guest user rows are gone", num(`select count(*) from "User" where id in (${q(G1)}, ${q(G2)})`) === 0);
    check("deleted group: real members' user rows remain", num(`select count(*) from "User" where id in (${q(A.id)}, ${q(B.id)})`) === 2);
    check("deleted group: group:<gid>:<uid> and groups:<uid>:active cleared for A and B",
      (await r.exists([`group:${g}:${A.id}`, `group:${g}:${B.id}`, `groups:${A.id}:active`, `groups:${B.id}:active`])) === 0);
    const onGroup = sub.got.find((m) => m.channel === `group:${g}` && m.data?.type === "GROUP_DELETED");
    check("GROUP_DELETED published on group:<gid> with groupId", onGroup?.data?.groupId === g, JSON.stringify(sub.got));
    for (const [n, u] of [["A", A], ["B", B]]) {
      const ev = sub.got.find((m) => m.channel === `user:${u.id}` && m.data?.type === "GROUP_DELETED");
      check(`GROUP_DELETED published on user:<${n}> with groupId`, ev?.data?.groupId === g, JSON.stringify(sub.got.filter((m) => m.channel === `user:${u.id}`)));
    }
    const deleted = sub.got.filter((m) => m.data?.type === "GROUP_DELETED");
    check("GROUP_DELETED is published only after the commit (group row already gone)",
      deleted.length > 0 && deleted.every((m) => m.groupGone === true), JSON.stringify(deleted.map((m) => m.groupGone)));
    const after = await detail(B, g);
    check("member GET of the deleted group -> 403/404", after.status === 403 || after.status === 404, show(after));
  }
  {
    const [A, B, C] = await users(3, "dsp");
    const g = await createGroup(A, `lc-dsp-${RUN}`);
    await addMembers(A, g, [B, C]);
    const third = 100 / 3;
    await expense(A, g, 100, [{ userId: A.id, amount: third }, { userId: B.id, amount: third }, { userId: C.id, amount: third }]);
    for (const u of [B, C]) {
      const owed = (await detail(u, g)).json?.debts?.find((d) => d.userId === A.id)?.amount ?? 0;
      await settle(u, g, Math.round(Math.abs(owed) * 100) / 100, u.id, A.id);
    }
    const dl = await del(A, `/api/groups/${g}`);
    check("DELETE group settled up to sub-paisa residue (100/3 split) -> 200", dl.status === 200 && !groupExists(g), show(dl));
  }
  {
    const [A] = await users(1, "dse");
    const g = await createGroup(A, `lc-dse-${RUN}`);
    const dl = await del(A, `/api/groups/${g}`);
    check("DELETE group with no expenses -> 200", dl.status === 200 && !groupExists(g), show(dl));
  }
}

// q8-delete-fk-500-guest-outside-group
async function groupDeleteLegacyGuest() {
  const [A] = await users(1, "dlg");
  const g = await createGroup(A, `lc-dlg-${RUN}`);
  const g2 = await createGroup(A, `lc-dlg2-${RUN}`);
  const G = await addGuest(A, g, "Legacy Guest");
  const inGroup = await expense(A, g, 10, [{ userId: G, amount: 10 }]);
  await settle(A, g, 10, G, A.id);
  const soloExp = randomUUID(), soloSplit = randomUUID(), otherExp = randomUUID(), otherSplit = randomUUID(), soloSet = randomUUID();
  sql(`insert into "Expense"(id, description, amount, "paidById", "updatedAt") values (${q(soloExp)}, 'lc legacy solo', 20, ${q(A.id)}, now())`);
  sql(`insert into "ExpenseSplit"(id, amount, "expenseId", "userId") values (${q(soloSplit)}, 20, ${q(soloExp)}, ${q(G)})`);
  sql(`insert into "Expense"(id, description, amount, "paidById", "groupId", "updatedAt") values (${q(otherExp)}, 'lc legacy cross-group', 15, ${q(G)}, ${q(g2)}, now())`);
  sql(`insert into "ExpenseSplit"(id, amount, "expenseId", "userId") values (${q(otherSplit)}, 15, ${q(otherExp)}, ${q(A.id)})`);
  sql(`insert into "Settlement"(id, amount, "payerId", "receiverId") values (${q(soloSet)}, 5, ${q(G)}, ${q(A.id)})`);

  const dl = await del(A, `/api/groups/${g}`);
  check("DELETE settled group whose guest is referenced by legacy rows outside the group -> 200 (not 500)", dl.status === 200, show(dl));
  check("legacy-guest delete removed the group and its own expense", !groupExists(g) &&
    num(`select count(*) from "Expense" where id=${q(inGroup.json?.id ?? "")}`) === 0);
  check("legacy-guest delete detached the guest (row kept, placeholderGroupId null)",
    sql(`select coalesce("placeholderGroupId", 'NULL') from "User" where id=${q(G)}`) === "NULL");
  check("legacy-guest delete kept the outside solo split, cross-group expense and solo settlement",
    num(`select count(*) from "ExpenseSplit" where id in (${q(soloSplit)}, ${q(otherSplit)})`) === 2 &&
      num(`select count(*) from "Expense" where id in (${q(soloExp)}, ${q(otherExp)})`) === 2 &&
      num(`select count(*) from "Settlement" where id=${q(soloSet)}`) === 1 && groupExists(g2));
}

async function groupDeleteRaces() {
  const dd = [];
  for (let i = 0; i < 6; i++) {
    const [A, B] = await users(2, `drd${i}x`);
    const g = await createGroup(A, `lc-drd-${RUN}`);
    await addMembers(A, g, [B]);
    await call(`/api/groups/${g}/members/${B.id}`, { method: "PATCH", bearer: A.token, body: { role: "ADMIN" } });
    const res = await Promise.all([del(A, `/api/groups/${g}`), del(B, `/api/groups/${g}`)]);
    dd.push({ statuses: res.map((x) => x.status).sort().join("/"), gone: !groupExists(g) });
  }
  check("6x two admins DELETE the same group at once: one 200 and one 404 each time, group gone",
    dd.every((r) => r.statuses === "200/404" && r.gone), JSON.stringify(dd));

  const de = [];
  for (let i = 0; i < 6; i++) {
    const [A, B] = await users(2, `dre${i}x`);
    const g = await createGroup(A, `lc-dre-${RUN}`);
    await addMembers(A, g, [B]);
    const [dl, ex] = await Promise.all([del(A, `/api/groups/${g}`), expense(B, g, 100, [{ userId: A.id, amount: 100 }])]);
    de.push({ del: dl.status, exp: ex.status, exists: groupExists(g), rows: num(`select count(*) from "Expense" where "groupId"=${q(g)}`) });
  }
  check("6x DELETE group vs unsettling expense create: never 500", de.every((r) => r.del < 500 && r.exp < 500), JSON.stringify(de));
  check("6x DELETE group vs unsettling expense create: never both succeed",
    de.every((r) => !(r.del === 200 && r.exp === 201)), JSON.stringify(de));
  check("6x DELETE group vs expense: state matches the winner (deleted => no rows; expense kept => group exists)",
    de.every((r) => (r.del === 200 ? !r.exists && r.rows === 0 : r.exists && (r.exp !== 201 || r.rows === 1))), JSON.stringify(de));
}

// group-existence-oracle
async function existenceOracle() {
  const [A, M, X, L] = await users(4, "orc");
  const g = await createGroup(A, `lc-orc-${RUN}`);
  await addMembers(A, g, [M, L]);
  await leave(L, g);
  const target = (id) => `/api/groups/${id}`;
  const pairs = [
    ["PUT", (u, id) => put(u, target(id), { name: `lc-oracle-${RUN}` })],
    ["DELETE", (u, id) => del(u, target(id))],
  ];
  for (const [m, fn] of pairs) {
    const existing = await fn(X, g);
    const missing = await fn(X, MISSING_GROUP);
    check(`non-member ${m} existing group -> 404 'Group not found'`, errIs(existing, 404, "Group not found"), show(existing));
    check(`non-member ${m} missing group -> 404 'Group not found'`, errIs(missing, 404, "Group not found"), show(missing));
    check(`non-member ${m}: existing and missing bodies are identical`, existing.text === missing.text, `${existing.text} | ${missing.text}`);
    const former = await fn(L, g);
    check(`former member ${m} -> 404 'Group not found'`, errIs(former, 404, "Group not found"), show(former));
    const solo = await fn(A, "solo-transactions");
    check(`${m} /api/groups/solo-transactions -> 404`, solo.status === 404, show(solo));
  }
  check("non-member PUT/DELETE changed nothing", groupExists(g) && sql(`select name from "Group" where id=${q(g)}`) === `lc-orc-${RUN}`);
  const memberPut = await put(M, target(g), { name: "lc-member-rename" });
  check("non-admin member PUT -> 403", memberPut.status === 403, show(memberPut));
  const gx = await detail(X, g);
  const gm = await detail(X, MISSING_GROUP);
  check("non-member GET detail stays 403 for existing and missing groups", gx.status === 403 && gm.status === 403, `${show(gx)} | ${show(gm)}`);
}

// archived-consistency gaps
async function archivedConsistency() {
  const [A, B] = await users(2, "arc");
  const g = await createGroup(A, `lc-arc-${RUN}`);
  await addMembers(A, g, [B]);
  const ar = await put(A, `/api/groups/${g}`, { isArchived: true });
  check("archive -> 200 and one GROUP_ARCHIVED activity",
    ar.status === 200 && num(`select count(*) from "Activity" where "groupId"=${q(g)} and type='GROUP_ARCHIVED'`) === 1, show(ar));
  const d = await detail(B, g);
  check("archived group detail GET -> 200", d.status === 200, show(d));
  const le = await post(B, `/api/groups/${g}/expenses`, { amount: 10, description: "lc-arch-legacy", splits: [{ userId: A.id, amount: 10 }] });
  const me = await expense(B, g, 10, [{ userId: A.id, amount: 10 }]);
  const ls = await post(A, `/api/groups/${g}/settlements`, { amount: 20, payerId: A.id, receiverId: B.id });
  check("archived group still accepts legacy expense, main expense and legacy settlement -> 201",
    le.status === 201 && me.status === 201 && ls.status === 201, [le, me, ls].map(show).join(" | "));
  const strBool = await put(A, `/api/groups/${g}`, { isArchived: "false" });
  check("PUT isArchived 'false' (string) -> 400, still archived", loose(strBool, 400) && sql(`select "isArchived" from "Group" where id=${q(g)}`) === "t", show(strBool));
  const strSimp = await put(A, `/api/groups/${g}`, { simplifyDebts: "yes" });
  check("PUT simplifyDebts 'yes' -> 400, flag unchanged", loose(strSimp, 400) && simplifyOf(g) === "f", show(strSimp));
  const un = await put(A, `/api/groups/${g}`, { isArchived: false });
  check("unarchive -> 200 and logs one GROUP_UNARCHIVED activity",
    un.status === 200 && sql(`select "isArchived" from "Group" where id=${q(g)}`) === "f" &&
      num(`select count(*) from "Activity" where "groupId"=${q(g)} and type='GROUP_UNARCHIVED'`) === 1, show(un));
  const unarchivedActs = () => num(`select count(*) from "Activity" where "groupId"=${q(g)} and type='GROUP_UNARCHIVED'`);
  const unBefore = unarchivedActs();
  const unAgain = await put(A, `/api/groups/${g}`, { isArchived: false });
  check("unarchive of an active group (same value) -> 200, no new GROUP_UNARCHIVED",
    unAgain.status === 200 && unarchivedActs() === unBefore, show(unAgain));
  const empty = await put(A, `/api/groups/${g}`, {});
  check("PUT {} -> 200", empty.status === 200, show(empty));
  const blank = await put(A, `/api/groups/${g}`, { name: "   " });
  check("PUT blank name -> 200 and name unchanged", blank.status === 200 && sql(`select name from "Group" where id=${q(g)}`) === `lc-arc-${RUN}`, show(blank));
  const long = await put(A, `/api/groups/${g}`, { name: "n".repeat(101) });
  check("PUT 101-char group name -> 400, name unchanged", loose(long, 400) && sql(`select name from "Group" where id=${q(g)}`) === `lc-arc-${RUN}`, show(long));
  const max = "m".repeat(100);
  const atMax = await put(A, `/api/groups/${g}`, { name: max });
  check("PUT 100-char group name -> 200 and stored", atMax.status === 200 && sql(`select name from "Group" where id=${q(g)}`) === max, show(atMax));
  const emoji = "\u{1F600}".repeat(100);
  const emojiRes = await put(A, `/api/groups/${g}`, { name: emoji });
  check("PUT group name of 100 emoji (100 code points) -> 200", emojiRes.status === 200, show(emojiRes));
  const invisible = await put(A, `/api/groups/${g}`, { name: "Trip​   Goa﻿" });
  check("PUT name with zero-width chars and space runs -> 200 stored as 'Trip Goa'",
    invisible.status === 200 && sql(`select name from "Group" where id=${q(g)}`) === "Trip Goa", show(invisible));
  const longName = `lc-${RUN}-` + "n".repeat(5000);
  const created = await call("/api/groups", { method: "POST", bearer: A.token, body: { name: longName } });
  check("POST group with a 5000-char name -> 400, no row", loose(created, 400) &&
    num(`select count(*) from "Group" where name like ${q(`lc-${RUN}-nnnn%`)}`) === 0, show(created));
}

const allViews = (g, members) => Promise.all(members.map((u) => detail(u, g)));
const noRows = (views) => views.every((v) => v.status === 200 && (v.json?.debts ?? []).length === 0 && (v.json?.groupDebts ?? []).length === 0);
const rowsOf = (views) => views.map((v) => JSON.stringify(v.json?.groupDebts)).join(" | ");

// Settles every displayed groupDebts row as its debtor, re-reading after each settlement.
async function settleDisplayed(g, members, viewer) {
  const byId = new Map(members.map((u) => [u.id, u]));
  const results = [];
  for (let i = 0; i < 20; i += 1) {
    const row = ((await detail(viewer, g)).json?.groupDebts ?? [])[0];
    if (!row) break;
    const from = byId.get(row.fromUserId);
    if (!from) { results.push(`row from non-member ${row.fromUserId}`); break; }
    const st = await settle(from, g, row.amount, row.fromUserId, row.toUserId);
    results.push(st.status);
    if (st.status !== 201) break;
  }
  return results;
}

// review #7: a legacy row with exact half-paisa splits (48.50 / 4 = 12.125, as the pre-Phase-4
// web stored it) must round the same way for payer and debtor, so settling the shown rows clears it.
async function legacyHalfPaisaLedger() {
  for (const simplify of [true, false]) {
    const tag = simplify ? "hpo" : "hpf";
    const mode = simplify ? "simplify ON" : "simplify OFF";
    const [A, B, C, D] = await users(4, tag);
    const g = await createGroup(A, `lc-${tag}-${RUN}`);
    await addMembers(A, g, [B, C, D]);
    if (simplify) await setSimplify(A, g, true);
    const eid = `lc-${tag}-${RUN}`;
    sql(`insert into "Expense" (id, description, amount, "groupId", "paidById", "updatedAt") values (${q(eid)}, 'lc legacy', 48.5, ${q(g)}, ${q(A.id)}, now())`);
    for (const u of [A, B, C, D]) {
      sql(`insert into "ExpenseSplit" (id, amount, "expenseId", "userId") values (gen_random_uuid()::text, 12.125, ${q(eid)}, ${q(u.id)})`);
    }
    await bust(g, [A, B, C, D]);
    const dA = await detail(A, g);
    check(`${mode} legacy 12.125 x4: A is shown as owed 12.13 by each of B, C, D (half-paisa rounds the same on both sides)`,
      debtKey(dA.json?.debts) === [B, C, D].map((u) => `${u.id}:1213`).sort().join(","), JSON.stringify(dA.json?.debts));
    const settled = [];
    for (const u of [B, C, D]) {
      const owed = -((await detail(u, g)).json?.debts ?? []).find((d) => d.userId === A.id)?.amount;
      settled.push((await settle(u, g, owed, u.id, A.id)).status);
    }
    const views = await allViews(g, [A, B, C, D]);
    check(`${mode} legacy 12.125 x4: after B, C, D settle the shown amounts nobody sees a debt or transfer`,
      settled.every((s) => s === 201) && noRows(views), `settles=${settled} ${rowsOf(views)}`);
    const lA = await listEntry(A, g);
    check(`${mode} legacy 12.125 x4: A's list yourBalance is 0 after the shown rows are settled`,
      lA !== undefined && near(lA.yourBalance, 0), JSON.stringify(lA?.yourBalance));
    const lv = await leave(B, g);
    check(`${mode} legacy 12.125 x4: B leaves after settling -> 200`, lv.status === 200, show(lv));
    const dl = await del(A, `/api/groups/${g}`);
    check(`${mode} legacy 12.125 x4: admin deletes the fully settled group -> 200`, dl.status === 200 && !groupExists(g), show(dl));
  }
}

// review #16: a 1-paisa balance is a real balance: it is displayed, it blocks exit and delete,
// and settling the displayed row unblocks both.
async function onePaisaBalances() {
  for (const simplify of [true, false]) {
    const tag = simplify ? "opo" : "opf";
    const mode = simplify ? "simplify ON" : "simplify OFF";
    const [A, B] = await users(2, tag);
    const g = await createGroup(A, `lc-${tag}-${RUN}`);
    await addMembers(A, g, [B]);
    if (simplify) await setSimplify(A, g, true);
    const e = await expense(A, g, 0.01, [{ userId: B.id, amount: 0.01 }], { paidById: A.id });
    const [dA, dB] = await allViews(g, [A, B]);
    check(`${mode} 0.01 debt: B's detail shows B owes A 0.01 and A's groupDebts shows B->A 0.01`,
      e.status === 201 && debtKey(dB.json?.debts) === `${A.id}:-1` && transferKey(dA.json?.groupDebts) === `${B.id}>${A.id}:1`,
      `${show(e)} B=${JSON.stringify(dB.json?.debts)} A=${JSON.stringify(dA.json?.groupDebts)}`);
    const lB = await listEntry(B, g);
    check(`${mode} 0.01 debt: B's list entry shows the 0.01 row and yourBalance -0.01`,
      debtKey(lB?.debts) === `${A.id}:-1` && near(lB?.yourBalance, -0.01), JSON.stringify(lB));
    const lv = await leave(B, g);
    check(`${mode} 0.01 debt: B's leave -> 400 with the existing message (the blocking balance is displayed)`,
      errIs(lv, 400, UNSETTLED_LEAVE, "MEMBER_UNSETTLED") && isMember(g, B.id), show(lv));
    const dl = await del(A, `/api/groups/${g}`);
    check(`${mode} 0.01 debt: group DELETE -> 409 GROUP_UNSETTLED`, errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED") && groupExists(g), show(dl));
    const st = await settle(B, g, 0.01, B.id, A.id);
    const views = await allViews(g, [A, B]);
    check(`${mode} 0.01 debt: B settles the displayed 0.01 -> 201 and nobody sees a row`, st.status === 201 && noRows(views),
      `${show(st)} ${rowsOf(views)}`);
    const lv2 = await leave(B, g);
    check(`${mode} 0.01 debt settled: B's leave -> 200`, lv2.status === 200 && !isMember(g, B.id), show(lv2));
    const dl2 = await del(A, `/api/groups/${g}`);
    check(`${mode} 0.01 debt settled: group DELETE -> 200`, dl2.status === 200 && !groupExists(g), show(dl2));
  }
}

// review #16 (realistic): three members each pay 10 with the server's equal split. Any leftover
// paisa is displayed exactly when it blocks delete, and settling the displayed rows unblocks it.
async function equalSplitResidue() {
  for (const simplify of [true, false]) {
    const tag = simplify ? "eqo" : "eqf";
    const mode = simplify ? "simplify ON" : "simplify OFF";
    const [A, B, C] = await users(3, tag);
    const g = await createGroup(A, `lc-${tag}-${RUN}`);
    await addMembers(A, g, [B, C]);
    if (simplify) await setSimplify(A, g, true);
    const made = [];
    for (const u of [A, B, C]) made.push((await expense(u, g, 10, undefined, { paidById: u.id })).status);
    const views = await allViews(g, [A, B, C]);
    const shown = views.some((v) => (v.json?.groupDebts ?? []).length > 0);
    const dl = await del(A, `/api/groups/${g}`);
    check(`${mode} 3 x 10 equal splits: DELETE is blocked exactly when a balance is displayed`,
      made.every((s) => s === 201) && (shown ? errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED") : dl.status === 200),
      `made=${made} shown=${shown} ${show(dl)} ${rowsOf(views)}`);
    if (!shown || dl.status !== 409) continue;
    const results = await settleDisplayed(g, [A, B, C], A);
    const after = await allViews(g, [A, B, C]);
    check(`${mode} 3 x 10 equal splits: every displayed leftover can be settled, then nobody sees a row`,
      results.every((s) => s === 201) && noRows(after), `settles=${results} ${rowsOf(after)}`);
    const dl2 = await del(A, `/api/groups/${g}`);
    check(`${mode} 3 x 10 equal splits: DELETE after settling the displayed rows -> 200`, dl2.status === 200 && !groupExists(g), show(dl2));
  }
}

// review #8: the list loads every group at once; a former member of G1 who is still in G2 keeps
// their real name in G1's rows, matching the detail route.
async function formerMemberListName() {
  const [A] = await users(1, "fnl");
  const X = await makeUser(`lc-fnx${++userSeq}`, { name: `Anita ${RUN}` });
  const g1 = await createGroup(A, `lc-fn1-${RUN}`);
  const g2 = await createGroup(A, `lc-fn2-${RUN}`);
  await addMembers(A, g1, [X]);
  await addMembers(A, g2, [X]);
  await expense(A, g1, 50, [{ userId: X.id, amount: 50 }], { paidById: A.id });
  dropMembership(g1, X.id);
  await bust(g1, [A, X]);
  await bust(g2, [A, X]);
  const lA = await listEntry(A, g1);
  const lRow = (lA?.debts ?? []).find((d) => d.userId === X.id);
  const dRow = ((await detail(A, g1)).json?.debts ?? []).find((d) => d.userId === X.id);
  check("list: former member of G1 still in G2 keeps their name in G1's debt row, matching the detail",
    lRow?.name === `Anita ${RUN}` && dRow?.name === lRow?.name && lRow?.isFormerMember === true,
    `list=${JSON.stringify(lRow)} detail=${JSON.stringify(dRow)}`);
}

// review #2: a ledger write blocked on the group row lock gives up after lock_timeout (5 s) with a
// retryable 503 instead of pinning a pooled connection until the holder releases.
async function lockWaitBound() {
  const [A, B] = await users(2, "lkw");
  const g = await createGroup(A, `lc-lkw-${RUN}`);
  await addMembers(A, g, [B]);
  const HOLD_S = 9;
  const holder = spawn("psql", ["-h", "localhost", "-p", process.env.E2E_PG_PORT ?? "55432", "-U", "postgres", "-d", "splitkaro_test", "-c",
    `begin; select id from "Group" where id = ${q(g)} for update; select pg_sleep(${HOLD_S}); commit;`], { stdio: "ignore" });
  const exited = new Promise((resolve) => holder.on("exit", resolve));
  await sleep(1000);
  const key = `lc-lkw-${RUN}-key`;
  const body = { groupId: g, amount: 30, description: `lc-lkw-${RUN}` };
  const started = Date.now();
  const blocked = await post(A, "/api/expenses", body, { "Idempotency-Key": key });
  const waited = Date.now() - started;
  check("expense POST blocked by a held group lock -> 503 busy with Retry-After, well before the holder releases",
    blocked.status === 503 && blocked.json?.message === "The server is busy, please try again" &&
      blocked.headers.get("retry-after") === "1" && waited < (HOLD_S - 1) * 1000 - 500,
    `${show(blocked)} after ${waited} ms`);
  await exited;
  const retry = await post(A, "/api/expenses", body, { "Idempotency-Key": key });
  check("retry with the same Idempotency-Key after the lock is released -> 201 and exactly one row",
    retry.status === 201 && num(`select count(*) from "Expense" where "groupId"=${q(g)}`) === 1, show(retry));
}

const settleLegacy = (u, g, amount, payerId, receiverId) =>
  post(u, `/api/groups/${g}/settlements`, { amount, payerId, receiverId });
const guestBalances = (u, g, guestId) => call(`/api/groups/${g}/members/${guestId}/balances`, { bearer: u.token });
const settlementCount = (g) => num(`select count(*) from "Settlement" where "groupId"=${q(g)}`);

// User decision 2026-10-18: any current member may settle with someone who left, up to the
// balance shown for them, so a former member's leftover balance no longer blocks delete forever.
async function formerMemberSettlement() {
  for (const simplify of [true, false]) {
    const mode = simplify ? "simplify ON" : "simplify OFF";
    {
      // A 1-paisa residue with a real former member: only A, the current-member side, may record it (Q29).
      const tag = simplify ? "fso" : "fsf";
      const [A, B, C] = await users(3, tag);
      const g = await createGroup(A, `lc-${tag}-${RUN}`);
      await addMembers(A, g, [B, C]);
      if (simplify) await setSimplify(A, g, true);
      const e = await expense(A, g, 0.01, [{ userId: B.id, amount: 0.01 }], { paidById: A.id });
      dropMembership(g, B.id);
      await bust(g, [A, B, C]);
      const row = ((await detail(A, g)).json?.debts ?? []).find((d) => d.userId === B.id);
      check(`${mode} former member owes 0.01: A's detail shows the row with isFormerMember`,
        e.status === 201 && near(row?.amount, 0.01) && row?.isFormerMember === true, JSON.stringify(row));
      const dl = await del(A, `/api/groups/${g}`);
      check(`${mode} former member owes 0.01: group DELETE -> 409`, errIs(dl, 409, GROUP_UNSETTLED, "GROUP_UNSETTLED"), show(dl));
      const before = settlementCount(g);
      const wrong = await settle(A, g, 0.01, A.id, B.id);
      check(`${mode} former member owes 0.01: A paying B 0.01 -> 400 FORMER_MEMBER_SETTLEMENT_DIRECTION`,
        errIs(wrong, 400, FORMER_DIRECTION, "FORMER_MEMBER_SETTLEMENT_DIRECTION"), show(wrong));
      const over = await settle(A, g, 0.02, B.id, A.id);
      check(`${mode} former member owes 0.01: recording 0.02 from B -> 400 FORMER_MEMBER_SETTLEMENT_TOO_LARGE`,
        errIs(over, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE"), show(over));
      const third = await settle(C, g, row?.amount ?? 0.01, B.id, A.id);
      check(`${mode} C (current member, not a party) records the shown 0.01 from former member B to A -> 403 SETTLEMENT_NOT_PARTY`,
        errIs(third, 403, "Only the payer or the receiver can record this payment", "SETTLEMENT_NOT_PARTY"), show(third));
      check(`${mode} rejected former-member payments stored nothing`, settlementCount(g) === before);
      const ok = await settle(A, g, row?.amount ?? 0.01, B.id, A.id);
      check(`${mode} A (receiver, current member) records the shown 0.01 from former member B -> 201`,
        ok.status === 201 && ok.json?.payerId === B.id && ok.json?.receiverId === A.id && settlementCount(g) === before + 1, show(ok));
      const again = await settle(A, g, 0.01, B.id, A.id);
      check(`${mode} a second 0.01 from B after the balance is cleared -> 400 TOO_LARGE`,
        errIs(again, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE"), show(again));
      const views = await allViews(g, [A, C]);
      check(`${mode} after settling the former member nobody sees a row`, noRows(views), rowsOf(views));
      const dl2 = await del(A, `/api/groups/${g}`);
      check(`${mode} former member settled: group DELETE -> 200`, dl2.status === 200 && !groupExists(g), show(dl2));
    }
    {
      // A larger legacy residue (unrounded SQL split) between a current guest and a former member.
      const tag = simplify ? "fgo" : "fgf";
      const [A, B] = await users(2, tag);
      const g = await createGroup(A, `lc-${tag}-${RUN}`);
      await addMembers(A, g, [B]);
      if (simplify) await setSimplify(A, g, true);
      const G = await addGuest(A, g, "Legacy Guest");
      const eid = `lc-${tag}-${RUN}`;
      sql(`insert into "Expense" (id, description, amount, "groupId", "paidById", "updatedAt") values (${q(eid)}, 'lc legacy', 48.75, ${q(g)}, ${q(B.id)}, now())`);
      sql(`insert into "ExpenseSplit" (id, amount, "expenseId", "userId") values (gen_random_uuid()::text, 24.375, ${q(eid)}, ${q(B.id)}), (gen_random_uuid()::text, 24.375, ${q(eid)}, ${q(G)})`);
      dropMembership(g, B.id);
      await bust(g, [A, B]);
      const gb = await guestBalances(A, g, G);
      const row = (gb.json?.balances ?? []).find((b) => b.userId === B.id);
      check(`${mode} legacy 24.375 residue: guest balances show G owes former member B 24.38 with isFormerMember`,
        gb.status === 200 && near(row?.amount, -24.38) && row?.isFormerMember === true, show(gb));
      const rm = await removeMember(A, g, G);
      check(`${mode} legacy residue: removing the guest -> 400 MEMBER_UNSETTLED`, errIs(rm, 400, UNSETTLED_REMOVE, "MEMBER_UNSETTLED"), show(rm));
      const over = await settleLegacy(A, g, 24.39, G, B.id);
      check(`${mode} legacy residue: 24.39 from G to B -> 400 FORMER_MEMBER_SETTLEMENT_TOO_LARGE`,
        errIs(over, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE"), show(over));
      const wrong = await settleLegacy(A, g, 1, B.id, G);
      check(`${mode} legacy residue: B paying G -> 400 FORMER_MEMBER_SETTLEMENT_DIRECTION`,
        errIs(wrong, 400, FORMER_DIRECTION, "FORMER_MEMBER_SETTLEMENT_DIRECTION"), show(wrong));
      const part = await settleLegacy(A, g, 10, G, B.id);
      const gb2 = await guestBalances(A, g, G);
      const row2 = (gb2.json?.balances ?? []).find((b) => b.userId === B.id);
      check(`${mode} legacy residue: a partial 10 from G to B -> 201 and the shown balance drops to 14.38`,
        part.status === 201 && near(row2?.amount, -14.38), `${show(part)} ${JSON.stringify(row2)}`);
      // The guest panel's "Mark settled" sends the shown amount through the group settlements route.
      const ok = await settleLegacy(A, g, Math.abs(row2?.amount ?? 14.38), G, B.id);
      const gb3 = await guestBalances(A, g, G);
      check(`${mode} legacy residue: Mark settled with the shown 14.38 -> 201 and the guest has no balances`,
        ok.status === 201 && gb3.status === 200 && (gb3.json?.balances ?? []).length === 0, `${show(ok)} ${show(gb3)}`);
      const rm2 = await removeMember(A, g, G);
      check(`${mode} legacy residue settled: the guest is removed -> 200`, rm2.status === 200 && !isMember(g, G), show(rm2));
      const dl = await del(A, `/api/groups/${g}`);
      check(`${mode} legacy residue settled: group DELETE -> 200`, dl.status === 200 && !groupExists(g), show(dl));
    }
    {
      // A removed guest (no member row) is a former member too.
      const tag = simplify ? "fro" : "frg";
      const [A, B] = await users(2, tag);
      const g = await createGroup(A, `lc-${tag}-${RUN}`);
      await addMembers(A, g, [B]);
      if (simplify) await setSimplify(A, g, true);
      const G = await addGuest(A, g, "Removed Guest");
      await expense(A, g, 0.01, [{ userId: G, amount: 0.01 }], { paidById: A.id });
      dropMembership(g, G);
      await bust(g, [A, B]);
      const byB = await settle(B, g, 0.01, G, A.id);
      check(`${mode} removed guest owes A 0.01: B (non-admin, not a party) records it -> 403 SETTLEMENT_NOT_PARTY`,
        errIs(byB, 403, "Only the payer or the receiver can record this payment", "SETTLEMENT_NOT_PARTY"), show(byB));
      const ok = await settle(A, g, 0.01, G, A.id);
      const dl = await del(A, `/api/groups/${g}`);
      check(`${mode} removed guest owes 0.01: A records it -> 201, then group DELETE -> 200`,
        ok.status === 201 && dl.status === 200 && !groupExists(g), `${show(ok)} ${show(dl)}`);
    }
  }
}

async function formerMemberSettlementCaps() {
  // Former member F owes A 10 and C 5 pairwise (net -15). OFF caps each pair, ON caps the net.
  for (const simplify of [false, true]) {
    const mode = simplify ? "simplify ON" : "simplify OFF";
    const tag = simplify ? "fco" : "fcf";
    const [A, C, F, D, X] = await users(5, tag);
    const g = await createGroup(A, `lc-${tag}-${RUN}`);
    await addMembers(A, g, [C, F, D]);
    if (simplify) await setSimplify(A, g, true);
    await expense(A, g, 10, [{ userId: F.id, amount: 10 }], { paidById: A.id });
    await expense(C, g, 5, [{ userId: F.id, amount: 5 }], { paidById: C.id });
    await expense(A, g, 7, [{ userId: D.id, amount: 7 }], { paidById: A.id });
    dropMembership(g, F.id);
    dropMembership(g, D.id);
    await bust(g, [A, C, F, D]);
    const toC = await settle(C, g, 6, F.id, C.id);
    if (simplify) {
      check(`${mode} F owes 15 net: recording 6 from F to C (pairwise only 5) -> 201, the net cap allows it`, toC.status === 201, show(toC));
      const rest = await settle(A, g, 9.01, F.id, A.id);
      check(`${mode} F's remaining net is 9: 9.01 from F to A -> 400 TOO_LARGE`,
        errIs(rest, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE"), show(rest));
      const exact = await settle(A, g, 9, F.id, A.id);
      check(`${mode} 9 from F to A -> 201`, exact.status === 201, show(exact));
      // F's 6 to C overpaid C's own 5, so C now owes A 1 between current members.
      const cRest = await settle(C, g, 1, C.id, A.id);
      check(`${mode} C settles the 1 the net shift left with A -> 201`, cRest.status === 201, show(cRest));
    } else {
      check(`${mode} F owes C 5 pairwise: recording 6 from F to C -> 400 TOO_LARGE`,
        errIs(toC, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE"), show(toC));
      const toCOk = await settle(C, g, 5, F.id, C.id);
      const toAOk = await settle(A, g, 10, F.id, A.id);
      check(`${mode} the exact pairwise amounts (5 to C, 10 to A) -> 201 each`, toCOk.status === 201 && toAOk.status === 201,
        `${show(toCOk)} | ${show(toAOk)}`);
    }
    const net = num(`select coalesce(sum(case when "payerId"=${q(F.id)} then amount else -amount end), 0) from "Settlement" where "groupId"=${q(g)} and ${q(F.id)} in ("payerId", "receiverId")`);
    check(`${mode} F's recorded payments total exactly the 15 F owed`, net === 15, String(net));
    // Neither side of a payment between two former (real) members can record it any more, so Q29 refuses it first.
    const both = await settle(A, g, 1, D.id, F.id);
    check(`${mode} both parties former members -> 403 SETTLEMENT_NOT_PARTY, nothing stored`,
      errIs(both, 403, "Only the payer or the receiver can record this payment", "SETTLEMENT_NOT_PARTY") && num(`select count(*) from "Settlement" where "groupId"=${q(g)} and "payerId"=${q(D.id)}`) === 0, show(both));
    const [G1, G2] = [await addGuest(A, g, "Gone One"), await addGuest(A, g, "Gone Two")];
    dropMembership(g, G1);
    dropMembership(g, G2);
    await bust(g, [A, C]);
    const guests = await settle(A, g, 1, G1, G2);
    check(`${mode} both parties former guests, recorded by the admin -> 400 BOTH_FORMER, nothing stored`,
      errIs(guests, 400, BOTH_FORMER) && num(`select count(*) from "Settlement" where "groupId"=${q(g)} and "payerId"=${q(G1)}`) === 0, show(guests));
    const stranger = await settle(A, g, 1, X.id, A.id);
    check(`${mode} a never-in-ledger payer -> 400 as before`, errIs(stranger, 400, NOT_MEMBERS), show(stranger));
    const outsider = await settle(X, g, 7, D.id, A.id);
    check(`${mode} a non-member requester settling a former member -> 404 Group not found`,
      errIs(outsider, 404, "Group not found"), show(outsider));
    const formerReq = await settle(D, g, 7, D.id, A.id);
    check(`${mode} the former member themself as requester -> 404 Group not found`, errIs(formerReq, 404, "Group not found"), show(formerReq));
    const dByC = await settle(C, g, 7, D.id, A.id);
    check(`${mode} D's 7 to A recorded by C (not a party) -> 403 SETTLEMENT_NOT_PARTY`,
      errIs(dByC, 403, "Only the payer or the receiver can record this payment", "SETTLEMENT_NOT_PARTY"), show(dByC));
    const dOk = await settle(A, g, 7, D.id, A.id);
    check(`${mode} D's 7 recorded by A (the receiver) -> 201`, dOk.status === 201, show(dOk));
    const ordinary = await settle(C, g, 1000, C.id, A.id);
    check(`${mode} a settlement between current members is not capped (1000 with no debt) -> 201`, ordinary.status === 201, show(ordinary));
    const back = await settle(A, g, 1000, A.id, C.id);
    const dl = await del(A, `/api/groups/${g}`);
    check(`${mode} everything settled: group DELETE -> 200`, back.status === 201 && dl.status === 200 && !groupExists(g), `${show(back)} ${show(dl)}`);
  }
}

async function formerMemberSettlementRaces() {
  for (const simplify of [true, false]) {
    const mode = simplify ? "simplify ON" : "simplify OFF";
    const tag = simplify ? "fxo" : "fxf";
    const [A, B, C, F] = await users(4, tag);
    const g = await createGroup(A, `lc-${tag}-${RUN}`);
    await addMembers(A, g, [B, C, F]);
    if (simplify) await setSimplify(A, g, true);
    await expense(A, g, 12, [{ userId: F.id, amount: 12 }], { paidById: A.id });
    dropMembership(g, F.id);
    await bust(g, [A, B, C, F]);
    // A is the only current member who may record F's payment to A (Q29), so A races itself.
    const results = await Promise.all(Array.from({ length: 8 }, () => settle(A, g, 12, F.id, A.id)));
    const statuses = results.map((r) => r.status).join(",");
    const stored = num(`select coalesce(sum(amount), 0) from "Settlement" where "groupId"=${q(g)} and "payerId"=${q(F.id)}`);
    check(`${mode} 8 concurrent settlements of F's whole 12: exactly one 201, the rest 400 TOO_LARGE, never 500`,
      results.filter((r) => r.status === 201).length === 1 &&
        results.every((r) => r.status === 201 || errIs(r, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE")),
      statuses);
    check(`${mode} concurrent former-member settlements stored exactly 12`, stored === 12, String(stored));
    const parts = await Promise.all([A, A, A, A].map((u) => settle(u, g, 0.01, F.id, A.id)));
    check(`${mode} after the balance is cleared, concurrent 0.01 payments all -> 400`, parts.every((r) => r.status === 400),
      parts.map((r) => r.status).join(","));
  }
}

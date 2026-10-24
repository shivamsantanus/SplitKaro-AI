// Phase 7 "ownership" area: who may change money rows (Q33 expenses, Q29 recording group payments,
// Q31 payment undo) and the per-viewer canManage / canUndo flags on the read side.
import { RUN, addMembers, call, check, createGroup, makeUser, q, redis, sql } from "../e2e-security/lib.mjs";

const NOT_YOURS = "Only the person who added this expense can change it";
const NOT_PARTY = "Only the payer or the receiver can record this payment";
const UNDO_FORBIDDEN = "Only the person who recorded this payment, its payer or its receiver can undo it";
const NOT_FOUND = "Payment not found";
const FORMER_EXPENSE = "This expense involves someone who left the group";
const FORMER_TOO_LARGE = "This payment is more than the balance with someone who left the group";

const show = (res) => `${res.status} ${res.text.slice(0, 160)}`;
const num = (s) => Number(sql(s));
const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 0.005;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let userSeq = 0;
const users = (n, tag) => Promise.all(Array.from({ length: n }, () => makeUser(`own-${tag}${++userSeq}`)));

const post = (u, path, body) => call(path, { method: "POST", bearer: u.token, body });
const put = (u, path, body) => call(path, { method: "PUT", bearer: u.token, body });
const del = (u, path) => call(path, { method: "DELETE", bearer: u.token });
const get = (u, path) => call(path, { bearer: u.token });
const detail = async (u, g) => (await get(u, `/api/groups/${g}`)).json;
const expense = (u, g, amount, paidById, splits, description = `own-exp-${RUN}`) =>
  post(u, "/api/expenses", { groupId: g, amount, description, paidById, splits });
const soloExpense = (u, amount, paidById, splits, description = `own-solo-${RUN}`) =>
  post(u, "/api/expenses", { groupId: null, amount, description, paidById, splits });
const settle = (u, g, amount, payerId, receiverId) => post(u, "/api/settlements", { groupId: g, amount, payerId, receiverId });
const legacySettle = (u, g, amount, payerId, receiverId) => post(u, `/api/groups/${g}/settlements`, { amount, payerId, receiverId });
const undo = (u, id) => del(u, `/api/settlements/${id}`);
const leave = (u, g) => post(u, `/api/groups/${g}/leave`);
const setRole = (admin, g, uid, role) => call(`/api/groups/${g}/members/${uid}`, { method: "PATCH", bearer: admin.token, body: { role } });
const createdBy = (table, id) => sql(`select coalesce("createdById", 'NULL') from "${table}" where id=${q(id)}`);
const errIs = (res, status, message, code) =>
  res.status === status && res.json?.message === message && (code === undefined || res.json?.code === code);
const notYours = (res) => errIs(res, 403, NOT_YOURS, "EXPENSE_NOT_YOURS");
const notParty = (res) => errIs(res, 403, NOT_PARTY, "SETTLEMENT_NOT_PARTY");
const undoForbidden = (res) => errIs(res, 403, UNDO_FORBIDDEN, "SETTLEMENT_UNDO_FORBIDDEN");
const notFound = (res) => errIs(res, 404, NOT_FOUND);
const undone = (res) => res.status === 200 && res.json?.message === "Payment deleted";
const settlementExists = (id) => num(`select count(*) from "Settlement" where id=${q(id)}`) === 1;
const expenseExists = (id) => num(`select count(*) from "Expense" where id=${q(id)}`) === 1;
// Individual-payment activity rows have no group, so they are told apart by their (per-run) payer.
const deletedActs = (gid, amount, payerId) =>
  num(`select count(*) from "Activity" where type='SETTLEMENT_DELETED' and ${gid ? `"groupId"=${q(gid)}` : `"groupId" is null and metadata->>'payerId'=${q(payerId)}`} and metadata->>'amount'=${q(String(amount))}`);
const debtKey = (rows) => (rows ?? []).map((d) => `${d.userId}:${Math.round(d.amount * 100)}`).sort().join(",");
const transferKey = (rows) =>
  (rows ?? []).map((d) => `${d.fromUserId}>${d.toUserId}:${Math.round(d.amount * 100)}`).sort().join(",");
const rowsHaveCreator = (rows) => (rows ?? []).some((row) => row && Object.prototype.hasOwnProperty.call(row, "createdById"));
const withoutTop = (obj, key) => Object.fromEntries(Object.entries(obj ?? {}).filter(([k]) => k !== key));

async function bust(g, members) {
  const r = await redis();
  await r.del(members.flatMap((u) => [`group:${g}:${u.id}`, `groups:${u.id}:active`, `activities:${u.id}`]));
}

async function addGuest(admin, g, name) {
  const res = await post(admin, `/api/groups/${g}/members/placeholder`, { name });
  const id = res.json?.members?.[0]?.userId;
  if (!id) throw new Error(`guest add failed: ${show(res)}`);
  return id;
}

async function group(tag, members, owner) {
  const g = await createGroup(owner, `own-${tag}-${RUN}`);
  if (members.length) {
    const r = await addMembers(owner, g, members);
    if (r.status !== 201) throw new Error(`add members ${tag}: ${show(r)}`);
  }
  return g;
}

const must = (res, what) => {
  if (res.status !== 201) throw new Error(`${what}: ${show(res)}`);
  return res.json;
};

async function canManageOf(viewer, g, expenseId) {
  return (await detail(viewer, g))?.expenses?.find((e) => e.id === expenseId)?.canManage;
}
async function canUndoOf(viewer, g, settlementId) {
  return (await detail(viewer, g))?.settlements?.find((s) => s.id === settlementId)?.canUndo;
}

async function subscribe(channels) {
  const sub = (await redis()).duplicate();
  sub.on("error", () => {});
  await sub.connect();
  const got = [];
  await sub.subscribe(channels, (message, channel) => {
    let data = null;
    try { data = JSON.parse(message); } catch {}
    got.push({ channel, type: data?.type });
  });
  return { got, close: () => sub.quit().catch(() => {}) };
}

async function section(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(`${name}: section ran without crashing`, false, error?.stack?.split("\n").slice(0, 3).join(" | ") ?? String(error));
  }
}

export default async function run() {
  await section("create paths store createdById", createPaths);
  await section("group expense adder rule", groupAdderRule);
  await section("group expense fallbacks", groupFallbacks);
  await section("adder account deleted", adderDeleted);
  await section("solo adder rule", soloAdderRule);
  await section("solo legacy rows", soloLegacy);
  await section("activity actor rule", activityActor);
  await section("group settlement record matrix", recordMatrix);
  await section("undo matrix", undoMatrix);
  await section("undo restores balances", undoRestores);
  await section("undo with a former member", undoFormerMember);
  await section("double undo", doubleUndo);
  await section("read-side privacy", readSidePrivacy);
  await section("undo realtime", undoRealtime);
}

async function createPaths() {
  const [A, B, C] = await users(3, "cp");
  const g = await group("cp", [B, C], A);
  const e1 = await expense(B, g, 30, A.id, [{ userId: A.id, amount: 15 }, { userId: B.id, amount: 15 }]);
  check("POST /api/expenses (group) by B paid by A -> 201, createdById B",
    e1.status === 201 && createdBy("Expense", e1.json?.id) === B.id, `${show(e1)} ${createdBy("Expense", e1.json?.id)}`);
  const e2 = await post(C, `/api/groups/${g}/expenses`, { amount: 12, description: `own-legacy-${RUN}` });
  const e2id = e2.json?.id ?? sql(`select id from "Expense" where "groupId"=${q(g)} and amount=12`);
  check("legacy POST /api/groups/:id/expenses by C -> 201, createdById C",
    e2.status === 201 && createdBy("Expense", e2id) === C.id, `${show(e2)} ${createdBy("Expense", e2id)}`);
  const s1 = await settle(B, g, 3, B.id, A.id);
  check("POST /api/settlements (group) by payer B -> 201, createdById B",
    s1.status === 201 && createdBy("Settlement", s1.json?.id) === B.id, `${show(s1)} ${createdBy("Settlement", s1.json?.id)}`);
  const s2 = await legacySettle(A, g, 4, C.id, A.id);
  const s2id = s2.json?.id ?? sql(`select id from "Settlement" where "groupId"=${q(g)} and amount=4`);
  check("legacy POST /api/groups/:id/settlements by receiver A -> 201, createdById A",
    s2.status === 201 && createdBy("Settlement", s2id) === A.id, `${show(s2)} ${createdBy("Settlement", s2id)}`);
  const e3 = await soloExpense(B, 20, A.id, [{ userId: B.id, amount: 20 }]);
  check("solo POST by B with paidById A -> 201, createdById B (not the payer)",
    e3.status === 201 && createdBy("Expense", e3.json?.id) === B.id, `${show(e3)} ${createdBy("Expense", e3.json?.id)}`);
  const s3 = await post(B, "/api/settlements", { groupId: null, amount: 5, payerId: A.id, receiverId: B.id });
  check("solo settlement recorded by receiver B -> 201, createdById B",
    s3.status === 201 && createdBy("Settlement", s3.json?.id) === B.id, `${show(s3)} ${createdBy("Settlement", s3.json?.id)}`);
}

async function groupAdderRule() {
  const [A, B, C, D, X] = await users(5, "gar");
  const g = await group("gar", [B, C, D], A);
  const e = must(await expense(B, g, 90, C.id, [B, C, D].map((u) => ({ userId: u.id, amount: 30 }))), "gar expense");
  const flags = {};
  for (const [n, u] of [["B", B], ["A", A], ["C", C], ["D", D]]) flags[n] = await canManageOf(u, g, e.id);
  check("canManage on a group expense: adder B true; admin A, payer C, participant D false",
    flags.B === true && flags.A === false && flags.C === false && flags.D === false, JSON.stringify(flags));
  const body = (description) => ({ amount: 90, description, paidById: C.id, splits: [B, C, D].map((u) => ({ userId: u.id, amount: 30 })) });
  const row = () => sql(`select amount || '|' || description from "Expense" where id=${q(e.id)}`);
  const before = row();
  const byPayer = await put(C, `/api/expenses/${e.id}`, body("by payer"));
  check("payer (not adder) PUT -> 403 EXPENSE_NOT_YOURS", notYours(byPayer), show(byPayer));
  const byAdmin = await put(A, `/api/expenses/${e.id}`, body("by admin"));
  check("admin (not adder) PUT -> 403 EXPENSE_NOT_YOURS (no admin override)", notYours(byAdmin), show(byAdmin));
  const byOther = await put(D, `/api/expenses/${e.id}`, body("by other"));
  check("participant PUT -> 403 EXPENSE_NOT_YOURS", notYours(byOther), show(byOther));
  const delPayer = await del(C, `/api/expenses/${e.id}`);
  const delAdmin = await del(A, `/api/expenses/${e.id}`);
  check("payer and admin DELETE -> 403 EXPENSE_NOT_YOURS, row kept",
    notYours(delPayer) && notYours(delAdmin) && expenseExists(e.id), `${show(delPayer)} | ${show(delAdmin)}`);
  const outsiderPut = await put(X, `/api/expenses/${e.id}`, body("by outsider"));
  const outsiderDel = await del(X, `/api/expenses/${e.id}`);
  check("non-member PUT/DELETE -> 403 Forbidden (not the adder message)",
    errIs(outsiderPut, 403, "Forbidden") && errIs(outsiderDel, 403, "Forbidden"), `${show(outsiderPut)} | ${show(outsiderDel)}`);
  const malformed = await call(`/api/expenses/${e.id}`, { method: "PUT", bearer: D.token, rawBody: "{" });
  check("non-adder PUT with a malformed body -> 403 EXPENSE_NOT_YOURS (refused before body validation)", notYours(malformed), show(malformed));
  check("refused edits left the row unchanged", row() === before, row());
  const ok = await put(B, `/api/expenses/${e.id}`, body(`own-gar-edited-${RUN}`));
  check("adder B PUT -> 200, stored", ok.status === 200 && row() === `90|own-gar-edited-${RUN}`, show(ok));
  check("an edit keeps createdById (still B)", createdBy("Expense", e.id) === B.id, createdBy("Expense", e.id));

  // Legacy row: createdById NULL counts as added by the payer.
  sql(`update "Expense" set "createdById" = null where id=${q(e.id)}`);
  await bust(g, [A, B, C, D]);
  const lf = {};
  for (const [n, u] of [["C", C], ["B", B], ["A", A]]) lf[n] = await canManageOf(u, g, e.id);
  check("legacy NULL row: canManage payer C true; former adder B and admin A false",
    lf.C === true && lf.B === false && lf.A === false, JSON.stringify(lf));
  const legB = await put(B, `/api/expenses/${e.id}`, body("legacy by B"));
  const legA = await del(A, `/api/expenses/${e.id}`);
  check("legacy NULL row: non-payer B PUT and admin A DELETE -> 403 EXPENSE_NOT_YOURS", notYours(legB) && notYours(legA), `${show(legB)} | ${show(legA)}`);
  const legC = await put(C, `/api/expenses/${e.id}`, body(`own-gar-legacy-${RUN}`));
  check("legacy NULL row: payer C PUT -> 200", legC.status === 200 && row() === `90|own-gar-legacy-${RUN}`, show(legC));
  const legCDel = await del(C, `/api/expenses/${e.id}`);
  check("legacy NULL row: payer C DELETE -> 200, row gone", legCDel.status === 200 && !expenseExists(e.id), show(legCDel));

  // Guest payer: admins act for it only when there is no adder to fall back on.
  const G = await addGuest(A, g, "Own Guest");
  const ge = must(await expense(B, g, 20, G, [{ userId: G, amount: 10 }, { userId: D.id, amount: 10 }]), "guest-paid expense");
  const gb = { amount: 20, description: "guest edit", paidById: G, splits: [{ userId: G, amount: 10 }, { userId: D.id, amount: 10 }] };
  const gAdmin = await put(A, `/api/expenses/${ge.id}`, gb);
  check("guest-paid expense with an adder (B): admin A PUT -> 403 EXPENSE_NOT_YOURS", notYours(gAdmin), show(gAdmin));
  check("guest-paid expense with an adder: canManage B true, admin A false",
    (await canManageOf(B, g, ge.id)) === true && (await canManageOf(A, g, ge.id)) === false);
  check("guest payer is flagged isPlaceholder on the detail row",
    (await detail(A, g))?.expenses?.find((x) => x.id === ge.id)?.payer?.isPlaceholder === true);
  sql(`update "Expense" set "createdById" = null where id=${q(ge.id)}`);
  await bust(g, [A, B, C, D]);
  const gf = {};
  for (const [n, u] of [["A", A], ["B", B], ["D", D]]) gf[n] = await canManageOf(u, g, ge.id);
  check("legacy NULL guest-paid row: canManage admin A true; B and D false", gf.A === true && gf.B === false && gf.D === false, JSON.stringify(gf));
  const gB = await put(B, `/api/expenses/${ge.id}`, gb);
  check("legacy NULL guest-paid row: non-admin B PUT -> 403 EXPENSE_NOT_YOURS", notYours(gB), show(gB));
  await setRole(A, g, D.id, "ADMIN");
  await bust(g, [A, D]);
  check("legacy NULL guest-paid row: a second admin D sees canManage true", (await canManageOf(D, g, ge.id)) === true);
  const gA = await put(A, `/api/expenses/${ge.id}`, { ...gb, description: `own-guest-admin-${RUN}` });
  check("legacy NULL guest-paid row: admin A PUT -> 200", gA.status === 200, show(gA));
  const gDDel = await del(D, `/api/expenses/${ge.id}`);
  check("legacy NULL guest-paid row: admin D DELETE -> 200, row gone", gDDel.status === 200 && !expenseExists(ge.id), show(gDDel));
}

async function groupFallbacks() {
  const [A, B, C, D, E] = await users(5, "gfb");
  const g = await group("gfb", [B, C, D, E], A);
  const G = await addGuest(A, g, "Fallback Guest");
  const e1 = must(await expense(B, g, 20, C.id, [{ userId: C.id, amount: 10 }, { userId: D.id, amount: 10 }]), "e1");
  const e2 = must(await expense(B, g, 10, G, [{ userId: G, amount: 5 }, { userId: D.id, amount: 5 }]), "e2");
  const e3 = must(await expense(B, g, 7, E.id, [{ userId: E.id, amount: 7 }]), "e3");
  const lb = await leave(B, g);
  const le = await leave(E, g);
  check("fallback setup: adder B and payer E (both settled) leave -> 200", lb.status === 200 && le.status === 200, `${show(lb)} | ${show(le)}`);
  check("createdById is kept after the adder leaves", createdBy("Expense", e1.id) === B.id);

  const f1 = { A: await canManageOf(A, g, e1.id), C: await canManageOf(C, g, e1.id), D: await canManageOf(D, g, e1.id) };
  check("adder left, payer C a member: canManage C true; admin A, D false", f1.C === true && f1.A === false && f1.D === false, JSON.stringify(f1));
  const body1 = (description) => ({ amount: 20, description, paidById: C.id, splits: [{ userId: C.id, amount: 10 }, { userId: D.id, amount: 10 }] });
  const a1 = await put(A, `/api/expenses/${e1.id}`, body1("admin"));
  check("adder left: admin A PUT -> 403 EXPENSE_NOT_YOURS", notYours(a1), show(a1));
  const c1 = await put(C, `/api/expenses/${e1.id}`, body1(`own-gfb-payer-${RUN}`));
  check("adder left: payer C PUT -> 200", c1.status === 200, show(c1));
  const bGone = await put(B, `/api/expenses/${e1.id}`, body1("former adder"));
  check("adder left: the former adder B PUT -> 403 Forbidden (not a member)", errIs(bGone, 403, "Forbidden"), show(bGone));

  const f2 = { A: await canManageOf(A, g, e2.id), C: await canManageOf(C, g, e2.id), D: await canManageOf(D, g, e2.id) };
  check("adder left, guest payer: canManage admin A true; C, D false", f2.A === true && f2.C === false && f2.D === false, JSON.stringify(f2));
  const body2 = { amount: 10, description: "guest", paidById: G, splits: [{ userId: G, amount: 5 }, { userId: D.id, amount: 5 }] };
  const c2 = await del(C, `/api/expenses/${e2.id}`);
  check("adder left, guest payer: non-admin C DELETE -> 403 EXPENSE_NOT_YOURS", notYours(c2), show(c2));
  const a2 = await put(A, `/api/expenses/${e2.id}`, body2);
  check("adder left, guest payer: admin A PUT -> 200", a2.status === 200, show(a2));

  const f3 = { A: await canManageOf(A, g, e3.id), C: await canManageOf(C, g, e3.id) };
  check("adder and payer both left: canManage admin A true, C false", f3.A === true && f3.C === false, JSON.stringify(f3));
  const c3 = await del(C, `/api/expenses/${e3.id}`);
  check("adder and payer both left: non-admin C DELETE -> 403 EXPENSE_NOT_YOURS", notYours(c3), show(c3));
  const a3 = await del(A, `/api/expenses/${e3.id}`);
  check("adder and payer both left: admin A passes the permission check, then 409 EXPENSE_HAS_FORMER_MEMBER, row kept",
    errIs(a3, 409, FORMER_EXPENSE, "EXPENSE_HAS_FORMER_MEMBER") && expenseExists(e3.id), show(a3));
}

async function adderDeleted() {
  const [A, C, X] = await users(3, "del");
  const g = await group("del", [C, X], A);
  const e = must(await expense(X, g, 20, A.id, [{ userId: A.id, amount: 10 }, { userId: C.id, amount: 10 }]), "deleted-adder expense");
  check("adder X stored on the expense before the account is deleted", createdBy("Expense", e.id) === X.id);
  sql(`delete from "User" where id=${q(X.id)}`);
  check("deleting the adder's account sets Expense.createdById NULL (ON DELETE SET NULL), row kept",
    expenseExists(e.id) && createdBy("Expense", e.id) === "NULL", createdBy("Expense", e.id));
  await bust(g, [A, C]);
  check("adder's account deleted: canManage payer A true, C false",
    (await canManageOf(A, g, e.id)) === true && (await canManageOf(C, g, e.id)) === false);
  const body = { amount: 20, description: `own-del-${RUN}`, paidById: A.id, splits: [{ userId: A.id, amount: 10 }, { userId: C.id, amount: 10 }] };
  const byC = await put(C, `/api/expenses/${e.id}`, body);
  check("adder's account deleted: C PUT -> 403 EXPENSE_NOT_YOURS", notYours(byC), show(byC));
  const byA = await put(A, `/api/expenses/${e.id}`, body);
  check("adder's account deleted: payer A PUT -> 200", byA.status === 200, show(byA));

  const [P, R, Y] = await users(3, "dls");
  const g2 = await group("dls", [R, Y], P);
  const G = await addGuest(P, g2, "Recorder Guest");
  await setRole(P, g2, Y.id, "ADMIN");
  const st = must(await settle(Y, g2, 6, G, R.id), "admin-recorded guest settlement");
  check("admin Y recorded a guest payment: createdById Y", createdBy("Settlement", st.id) === Y.id);
  sql(`delete from "User" where id=${q(Y.id)}`);
  check("deleting the recorder's account sets Settlement.createdById NULL, row kept",
    settlementExists(st.id) && createdBy("Settlement", st.id) === "NULL", createdBy("Settlement", st.id));
  await bust(g2, [P, R]);
  check("recorder deleted: receiver R and admin P (guest side) still see canUndo true",
    (await canUndoOf(R, g2, st.id)) === true && (await canUndoOf(P, g2, st.id)) === true);
  const u = await undo(R, st.id);
  check("recorder deleted: receiver R undoes -> 200", undone(u) && !settlementExists(st.id), show(u));
}

async function soloAdderRule() {
  const [A, B, C, X] = await users(4, "sar");
  const desc = `own-sar-${RUN}`;
  const e = must(await soloExpense(B, 60, A.id, [{ userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }], desc), "solo recorded expense");
  const rowFor = async (u) => (await get(u, "/api/groups/solo-transactions")).json?.expenses?.find((x) => x.id === e.id);
  const [rb, ra, rc] = [await rowFor(B), await rowFor(A), await rowFor(C)];
  const splitIds = (row) => (row?.splits ?? []).map((s) => s.userId).sort().join(",");
  check("solo recorder B (not payer) sees every split, canManage true, youActAsPayer false",
    splitIds(rb) === [B.id, C.id].sort().join(",") && rb?.canManage === true && rb?.youActAsPayer === false, JSON.stringify(rb ?? null).slice(0, 300));
  check("solo payer A sees every split, canManage false, youActAsPayer true",
    splitIds(ra) === [B.id, C.id].sort().join(",") && ra?.canManage === false && ra?.youActAsPayer === true, JSON.stringify(ra ?? null).slice(0, 300));
  check("solo co-participant C sees only their own split, canManage false",
    splitIds(rc) === C.id && rc?.canManage === false && rc?.youActAsPayer === false, JSON.stringify(rc ?? null).slice(0, 300));
  check("solo rows carry no createdById for recorder, payer or co-participant", ![rb, ra, rc].some((r) => r && "createdById" in r));
  const debtsC = (await get(C, "/api/groups/solo-transactions")).json?.debts ?? [];
  check("solo co-participant C's trimmed view does not name recorder B anywhere",
    !JSON.stringify((await get(C, "/api/groups/solo-transactions")).json ?? {}).includes(B.id) && debtsC.every((d) => d.userId !== B.id));
  const debtsB = (await get(B, "/api/groups/solo-transactions")).json?.debts ?? [];
  check("solo recorder B's balance counts only B's own share (owes A 30)", debtKey(debtsB) === `${A.id}:-3000`, JSON.stringify(debtsB));

  const body = (description) => ({ groupId: null, amount: 60, description, paidById: A.id, splits: [{ userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }] });
  const byA = await put(A, `/api/expenses/${e.id}`, body("payer"));
  const byC = await put(C, `/api/expenses/${e.id}`, body("participant"));
  check("solo payer A and co-participant C PUT -> 403 EXPENSE_NOT_YOURS", notYours(byA) && notYours(byC), `${show(byA)} | ${show(byC)}`);
  const byX = await put(X, `/api/expenses/${e.id}`, body("outsider"));
  check("solo outsider PUT -> 403 Forbidden", errIs(byX, 403, "Forbidden"), show(byX));
  const delA = await del(A, `/api/expenses/${e.id}`);
  check("solo payer A DELETE -> 403 EXPENSE_NOT_YOURS, row kept", notYours(delA) && expenseExists(e.id), show(delA));
  const byB = await put(B, `/api/expenses/${e.id}`, body(`${desc}-edited`));
  check("solo recorder B PUT keeping both splits -> 200",
    byB.status === 200 && num(`select count(*) from "ExpenseSplit" where "expenseId"=${q(e.id)}`) === 2, show(byB));
  check("solo recorder's edit keeps createdById", createdBy("Expense", e.id) === B.id);
}

async function soloLegacy() {
  const [A, B, O, P] = await users(4, "sle");
  const e = must(await soloExpense(B, 40, A.id, [{ userId: B.id, amount: 40 }]), "legacy solo");
  sql(`update "Expense" set "createdById" = null where id=${q(e.id)}`);
  for (const u of [A, B]) await (await redis()).del(`group:solo-transactions:${u.id}`);
  const rowFor = async (u) => (await get(u, "/api/groups/solo-transactions")).json?.expenses?.find((x) => x.id === e.id);
  check("legacy NULL solo row: payer A canManage true, recorder-turned-participant B false",
    (await rowFor(A))?.canManage === true && (await rowFor(B))?.canManage === false);
  const body = { groupId: null, amount: 40, description: `own-sle-${RUN}`, paidById: A.id, splits: [{ userId: B.id, amount: 40 }] };
  const byB = await put(B, `/api/expenses/${e.id}`, body);
  check("legacy NULL solo row: non-payer B PUT -> 403 EXPENSE_NOT_YOURS", notYours(byB), show(byB));
  const byA = await put(A, `/api/expenses/${e.id}`, body);
  check("legacy NULL solo row: payer A PUT -> 200", byA.status === 200, show(byA));

  const guestRes = await post(O, "/api/solo/guests", { name: `Own guest ${RUN}` });
  const G = guestRes.json?.guest?.id;
  if (!G) throw new Error(`solo guest: ${show(guestRes)}`);
  const ge = must(await soloExpense(O, 60, G, [{ userId: O.id, amount: 20 }, { userId: P.id, amount: 20 }, { userId: G, amount: 20 }]), "guest-paid solo");
  sql(`update "Expense" set "createdById" = null where id=${q(ge.id)}`);
  for (const u of [O, P]) await (await redis()).del(`group:solo-transactions:${u.id}`);
  const gRow = async (u) => (await get(u, "/api/groups/solo-transactions")).json?.expenses?.find((x) => x.id === ge.id);
  check("legacy NULL guest-paid solo row: guest owner O canManage true, P false",
    (await gRow(O))?.canManage === true && (await gRow(P))?.canManage === false);
  const gBody = (description) => ({ groupId: null, amount: 60, description, paidById: G, splits: [{ userId: O.id, amount: 20 }, { userId: P.id, amount: 20 }, { userId: G, amount: 20 }] });
  const byP = await put(P, `/api/expenses/${ge.id}`, gBody("by p"));
  check("legacy NULL guest-paid solo row: participant P PUT -> 403 EXPENSE_NOT_YOURS", notYours(byP), show(byP));
  const byO = await put(O, `/api/expenses/${ge.id}`, gBody(`own-sle-guest-${RUN}`));
  check("legacy NULL guest-paid solo row: guest owner O PUT -> 200", byO.status === 200, show(byO));

  sql(`update "Expense" set "createdById" = null where id=${q(ge.id)}`);
  sql(`update "User" set "placeholderOwnerId" = null where id=${q(G)}`);
  for (const u of [O, P]) await (await redis()).del(`group:solo-transactions:${u.id}`);
  const lockedPut = await put(O, `/api/expenses/${ge.id}`, gBody("orphan"));
  const lockedDel = await del(O, `/api/expenses/${ge.id}`);
  const pDel = await del(P, `/api/expenses/${ge.id}`);
  check("legacy NULL solo row paid by an ownerless guest stays locked: PUT/DELETE by participants -> 403 EXPENSE_NOT_YOURS, row kept",
    notYours(lockedPut) && notYours(lockedDel) && notYours(pDel) && expenseExists(ge.id), `${show(lockedPut)} | ${show(lockedDel)} | ${show(pDel)}`);
}

async function activityActor() {
  const [A, B, C] = await users(3, "act");
  const desc = `own-act-${RUN}`;
  must(await soloExpense(B, 60, A.id, [{ userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }], desc), "activity expense");
  const rowFor = async (u) => {
    await (await redis()).del(`activities:${u.id}`);
    const res = await get(u, "/api/activities");
    return (Array.isArray(res.json) ? res.json : []).find((a) => a.type === "EXPENSE_ADDED" && a.metadata?.description === desc);
  };
  const [rb, ra, rc] = [await rowFor(B), await rowFor(A), await rowFor(C)];
  const ids = (row) => (row?.metadata?.splitUserIds ?? []).slice().sort().join(",");
  const full = [B.id, C.id].sort().join(",");
  check("activity feed: actor B (not payer) sees the full splitUserIds", ids(rb) === full, JSON.stringify(rb?.metadata ?? null));
  check("activity feed: payer A sees the full splitUserIds", ids(ra) === full, JSON.stringify(ra?.metadata ?? null));
  check("activity feed: co-participant C sees only themselves in splitUserIds", ids(rc) === C.id, JSON.stringify(rc?.metadata ?? null));
  check("activity feed: no viewer gets participantIds", ![ra, rb, rc].some((r) => r?.metadata && "participantIds" in r.metadata));
}

async function recordMatrix() {
  const [A, B, C, D, X] = await users(5, "rec");
  const g = await group("rec", [B, C, D], A);
  const G1 = await addGuest(A, g, "Guest One");
  const G2 = await addGuest(A, g, "Guest Two");
  const count = () => num(`select count(*) from "Settlement" where "groupId"=${q(g)}`);
  const cases = [
    ["member B -> member C by payer B", B, B.id, C.id, 201],
    ["member B -> member C by receiver C", C, B.id, C.id, 201],
    ["member B -> member C by admin A (not a party)", A, B.id, C.id, 403],
    ["member B -> member C by third member D", D, B.id, C.id, 403],
    ["guest G1 -> member B by member side B", B, G1, B.id, 201],
    ["guest G1 -> member B by admin A", A, G1, B.id, 201],
    ["guest G1 -> member B by non-admin third C", C, G1, B.id, 403],
    ["member B -> guest G1 by member side B", B, B.id, G1, 201],
    ["member B -> guest G1 by admin A", A, B.id, G1, 201],
    ["member B -> guest G1 by non-admin third D", D, B.id, G1, 403],
    ["guest G1 -> guest G2 by admin A", A, G1, G2, 201],
    ["guest G1 -> guest G2 by member B", B, G1, G2, 403],
  ];
  const ids = {};
  for (const route of ["new", "legacy"]) {
    for (const [label, actor, payerId, receiverId, expected] of cases) {
      const before = count();
      const res = route === "new" ? await settle(actor, g, 1, payerId, receiverId) : await legacySettle(actor, g, 1, payerId, receiverId);
      const ok = expected === 201
        ? res.status === 201 && count() === before + 1
        : notParty(res) && count() === before;
      check(`${route} route: ${label} -> ${expected === 201 ? "201" : "403 SETTLEMENT_NOT_PARTY, nothing stored"}`, ok, show(res));
      if (route === "new" && res.status === 201) {
        ids[label] = res.json?.id;
        if (createdBy("Settlement", res.json?.id) !== actor.id) check(`${label}: createdById is the requester`, false, createdBy("Settlement", res.json?.id));
      }
    }
  }
  const outsider = await settle(X, g, 1, B.id, C.id);
  check("non-member requester -> 404 Group not found (before the party check)", errIs(outsider, 404, "Group not found"), show(outsider));
  const selfOutsider = await settle(X, g, 1, X.id, B.id);
  check("non-member naming themself as payer -> 404 Group not found", errIs(selfOutsider, 404, "Group not found"), show(selfOutsider));
  const unauth = await call("/api/settlements", { method: "POST", body: { groupId: g, amount: 1, payerId: B.id, receiverId: C.id } });
  check("unauthenticated record -> 401", unauth.status === 401, show(unauth));

  const d = await detail(A, g);
  const s = d?.settlements?.find((x) => x.id === ids["guest G1 -> member B by admin A"]);
  check("settlement rows carry payer/receiver isPlaceholder", s?.payer?.isPlaceholder === true && s?.receiver?.isPlaceholder === false, JSON.stringify(s ?? null).slice(0, 300));

  const flag = async (u, label) => canUndoOf(u, g, ids[label]);
  const bc = "member B -> member C by payer B";
  check("canUndo B->C (recorded by B): B true, C true, admin A false, D false",
    (await flag(B, bc)) === true && (await flag(C, bc)) === true && (await flag(A, bc)) === false && (await flag(D, bc)) === false);
  const gb = "guest G1 -> member B by member side B";
  check("canUndo G1->B (recorded by B): B true, admin A true, C false",
    (await flag(B, gb)) === true && (await flag(A, gb)) === true && (await flag(C, gb)) === false);
  const gg = "guest G1 -> guest G2 by admin A";
  check("canUndo G1->G2 (recorded by A): admin A true, B false", (await flag(A, gg)) === true && (await flag(B, gg)) === false);

  // The recorder keeps undo even after losing the role that let them record it.
  await setRole(A, g, C.id, "ADMIN");
  const byC = must(await settle(C, g, 2, G1, B.id), "settlement by temporary admin C");
  await setRole(A, g, C.id, "MEMBER");
  await bust(g, [A, B, C, D]);
  check("recorder demoted from admin: canUndo still true for C, false for D",
    (await canUndoOf(C, g, byC.id)) === true && (await canUndoOf(D, g, byC.id)) === false);
  const dUndo = await undo(D, byC.id);
  check("non-party, non-recorder D undo -> 403 SETTLEMENT_UNDO_FORBIDDEN", undoForbidden(dUndo), show(dUndo));
  const cUndo = await undo(C, byC.id);
  check("demoted recorder C undo -> 200", undone(cUndo) && !settlementExists(byC.id), show(cUndo));
}

async function undoMatrix() {
  const [A, B, C, D, X] = await users(5, "und");
  const g = await group("und", [B, C, D], A);
  const G1 = await addGuest(A, g, "Undo One");
  const G2 = await addGuest(A, g, "Undo Two");
  let amt = 10;
  const make = async (actor, payerId, receiverId) => {
    const amount = ++amt;
    return { ...must(await settle(actor, g, amount, payerId, receiverId), "undo matrix settlement"), amount };
  };
  const expectOk = async (label, actor, s) => {
    const res = await undo(actor, s.id);
    const acts = deletedActs(g, s.amount);
    const meta = sql(`select (metadata->>'payerId') || '|' || (metadata->>'receiverId') || '|' || coalesce("userId", '') from "Activity" where type='SETTLEMENT_DELETED' and "groupId"=${q(g)} and metadata->>'amount'=${q(String(s.amount))}`);
    check(`undo by ${label} -> 200 'Payment deleted', row gone, one SETTLEMENT_DELETED {amount,payerId,receiverId} by the caller`,
      undone(res) && !settlementExists(s.id) && acts === 1 && meta === `${s.payerId}|${s.receiverId}|${actor.id}`, `${show(res)} acts=${acts} ${meta}`);
  };
  const expectRefused = async (label, actor, s, test, what) => {
    const res = await undo(actor, s.id);
    check(`undo by ${label} -> ${what}, row kept, no activity`, test(res) && settlementExists(s.id) && deletedActs(g, s.amount) === 0, show(res));
  };

  await expectOk("the receiver (recorded by the payer)", C, await make(B, B.id, C.id));
  await expectOk("the payer (recorded by the receiver)", B, await make(C, B.id, C.id));
  await expectOk("the recorder", B, await make(B, B.id, C.id));
  const legacyRecorder = await make(B, B.id, C.id);
  sql(`update "Settlement" set "createdById" = ${q(D.id)} where id=${q(legacyRecorder.id)}`);
  await expectOk("a recorder who is neither side (pre-Q29 row)", D, legacyRecorder);
  await expectOk("an admin when a guest pays a member", A, await make(B, G1, B.id));
  await expectOk("an admin when a member pays a guest", A, await make(B, B.id, G1));
  await expectOk("an admin for a guest-to-guest payment", A, await make(A, G1, G2));
  await expectOk("the member side of a guest payment", B, await make(A, G1, B.id));

  const plain = await make(B, B.id, C.id);
  await expectRefused("an admin with no guest side", A, plain, undoForbidden, "403 SETTLEMENT_UNDO_FORBIDDEN");
  await expectRefused("a non-party member", D, plain, undoForbidden, "403 SETTLEMENT_UNDO_FORBIDDEN");
  await expectRefused("a non-member", X, plain, notFound, "404 Payment not found");
  const noAuth = await call(`/api/settlements/${plain.id}`, { method: "DELETE" });
  check("undo without auth -> 401, row kept", noAuth.status === 401 && settlementExists(plain.id), show(noAuth));
  const guestGuest = await make(A, G1, G2);
  await expectRefused("a non-admin member on a guest-to-guest payment", B, guestGuest, undoForbidden, "403 SETTLEMENT_UNDO_FORBIDDEN");
  const guestSide = await make(B, G1, B.id);
  await expectRefused("a non-admin third member on a guest payment", C, guestSide, undoForbidden, "403 SETTLEMENT_UNDO_FORBIDDEN");
  const unknown = await undo(A, `missing-${RUN}`);
  check("undo of an unknown id -> 404 Payment not found", notFound(unknown), show(unknown));
  const bad = await undo(A, "%20");
  check("undo of a blank id -> 404 Payment not found, never 500", bad.status === 404, show(bad));

  // Individual payments: only the two sides see them, so anyone else gets the missing-payment answer.
  const [P, R, Z] = await users(3, "uso");
  const solo = async (actor, payer, receiver, amount) =>
    ({ ...must(await post(actor, "/api/settlements", { groupId: null, amount, payerId: payer.id, receiverId: receiver.id }), "solo settlement"), amount });
  const s1 = await solo(P, P, R, 31.5);
  const zUndo = await undo(Z, s1.id);
  check("solo undo by an outsider -> 404 Payment not found, row kept", notFound(zUndo) && settlementExists(s1.id), show(zUndo));
  const rUndo = await undo(R, s1.id);
  check("solo undo by the receiver (recorded by the payer) -> 200, one SETTLEMENT_DELETED with groupId null",
    undone(rUndo) && !settlementExists(s1.id) && deletedActs(null, 31.5, P.id) === 1, `${show(rUndo)} acts=${deletedActs(null, 31.5, P.id)}`);
  const again = await undo(R, s1.id);
  check("solo undo again -> 404 Payment not found", notFound(again), show(again));
  const s2 = await solo(R, P, R, 32.5);
  const pUndo = await undo(P, s2.id);
  check("solo undo by the payer (recorded by the receiver) -> 200", undone(pUndo) && !settlementExists(s2.id), show(pUndo));
  const s3 = await solo(P, P, R, 33.5);
  const soloRows = (await get(P, "/api/groups/solo-transactions")).json?.settlements ?? [];
  const soloRow = soloRows.find((x) => x.id === s3.id);
  check("solo detail settlement row: canUndo true, no createdById", soloRow?.canUndo === true && !("createdById" in (soloRow ?? {})), JSON.stringify(soloRow ?? null).slice(0, 200));
  const gUndo = await undo(A, s3.id);
  check("a group admin cannot undo someone else's individual payment -> 404", notFound(gUndo) && settlementExists(s3.id), show(gUndo));
}

async function undoRestores() {
  for (const simplify of [false, true]) {
    const mode = simplify ? "simplify ON" : "simplify OFF";
    const [A, B, C] = await users(3, simplify ? "rso" : "rsf");
    const g = await group(simplify ? "rso" : "rsf", [B, C], A);
    if (simplify) await put(A, `/api/groups/${g}`, { simplifyDebts: true });
    must(await expense(A, g, 100, A.id, [{ userId: B.id, amount: 60 }, { userId: C.id, amount: 40 }]), "restore expense");
    must(await expense(B, g, 30, B.id, [{ userId: C.id, amount: 30 }]), "restore expense 2");
    const snap = async () => {
      const out = {};
      for (const [n, u] of [["A", A], ["B", B], ["C", C]]) {
        const d = await detail(u, g);
        out[n] = `${debtKey(d?.debts)}#${transferKey(d?.groupDebts)}`;
      }
      return JSON.stringify(out);
    };
    const before = await snap();
    const s = must(await settle(B, g, 25, B.id, A.id), "restore settlement");
    const during = await snap();
    check(`${mode} recording 25 from B to A changes the balances (sanity)`, during !== before, during);
    const u = await undo(A, s.id);
    const after = await snap();
    check(`${mode} undo -> 200 and every member's debts/groupDebts are back to before the payment, read straight from cache`,
      undone(u) && after === before, `${before} vs ${after}`);
  }

  const [P, R] = await users(2, "rss");
  must(await soloExpense(P, 90, P.id, [{ userId: P.id, amount: 45 }, { userId: R.id, amount: 45 }]), "solo restore expense");
  const soloDebts = async (u) => debtKey((await get(u, "/api/groups/solo-transactions")).json?.debts);
  const before = `${await soloDebts(P)}|${await soloDebts(R)}`;
  const s = must(await post(R, "/api/settlements", { groupId: null, amount: 45, payerId: R.id, receiverId: P.id }), "solo restore settlement");
  const during = `${await soloDebts(P)}|${await soloDebts(R)}`;
  const u = await undo(P, s.id);
  const after = `${await soloDebts(P)}|${await soloDebts(R)}`;
  check("solo undo -> both sides' cached balances reopen to before the payment", undone(u) && during === "|" && after === before, `${before} / ${during} / ${after}`);
}

async function undoFormerMember() {
  for (const simplify of [false, true]) {
    const mode = simplify ? "simplify ON" : "simplify OFF";
    const [A, B, F] = await users(3, simplify ? "ufo" : "uff");
    const g = await group(simplify ? "ufo" : "uff", [B, F], A);
    if (simplify) await put(A, `/api/groups/${g}`, { simplifyDebts: true });
    must(await expense(A, g, 10, A.id, [{ userId: F.id, amount: 10 }]), "former expense");
    const s = must(await settle(F, g, 10, F.id, A.id), "former's own payment");
    const lv = await leave(F, g);
    check(`${mode} F pays A 10 and leaves -> 200`, lv.status === 200, show(lv));
    await detail(A, g);
    const bUndo = await undo(B, s.id);
    check(`${mode} non-party B undoing the departed F's payment -> 403 SETTLEMENT_UNDO_FORBIDDEN`, undoForbidden(bUndo), show(bUndo));
    const fUndo = await undo(F, s.id);
    check(`${mode} the departed payer F undoing -> 404 Payment not found`, notFound(fUndo), show(fUndo));
    const aUndo = await undo(A, s.id);
    check(`${mode} receiver A undoes the departed F's payment -> 200`, undone(aUndo) && !settlementExists(s.id), show(aUndo));
    const d = await detail(A, g);
    const row = (d?.debts ?? []).find((x) => x.userId === F.id);
    const tr = (d?.groupDebts ?? []).find((x) => x.fromUserId === F.id && x.toUserId === A.id);
    check(`${mode} the reopened 10 shows on F's (left) row in A's debts and groupDebts`,
      near(row?.amount, 10) && row?.isFormerMember === true && near(tr?.amount, 10) && tr?.isFormerMember === true,
      `${JSON.stringify(row ?? null)} ${JSON.stringify(tr ?? null)}`);
    const dl = await del(A, `/api/groups/${g}`);
    check(`${mode} reopened former-member balance blocks group DELETE -> 409 GROUP_UNSETTLED`, dl.status === 409 && dl.json?.code === "GROUP_UNSETTLED", show(dl));
    const over = await settle(A, g, 10.01, F.id, A.id);
    check(`${mode} recording 10.01 from F -> 400 FORMER_MEMBER_SETTLEMENT_TOO_LARGE (the cap sees the reopened 10)`,
      errIs(over, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE"), show(over));
    const bRec = await settle(B, g, 10, F.id, A.id);
    check(`${mode} non-party B recording F's 10 -> 403 SETTLEMENT_NOT_PARTY`, notParty(bRec), show(bRec));
    const again = await settle(A, g, 10, F.id, A.id);
    const d2 = await detail(A, g);
    check(`${mode} A records the capped 10 again -> 201 and F's row is gone`,
      again.status === 201 && !(d2?.debts ?? []).some((x) => x.userId === F.id), `${show(again)} ${JSON.stringify(d2?.debts)}`);

    // Undo racing a capped re-record: the cap must see either the old or the new ledger, never both.
    const bad = [];
    let current = again.json?.id;
    for (let i = 0; i < 5; i++) {
      const [u, r] = await Promise.all([undo(A, current), settle(A, g, 10, F.id, A.id)]);
      const owed = (await detail(A, g))?.debts?.find((x) => x.userId === F.id)?.amount ?? 0;
      const consistent = undone(u) &&
        ((r.status === 201 && near(owed, 0)) || (errIs(r, 400, FORMER_TOO_LARGE, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE") && near(owed, 10)));
      if (!consistent) bad.push(`${u.status}/${r.status}/${owed}`);
      if (r.status === 201) current = r.json.id;
      else current = must(await settle(A, g, 10, F.id, A.id), "re-record after race").id;
    }
    check(`${mode} undo racing a capped former-member payment (5x): undo 200, record 201 only when the undo landed first`, bad.length === 0, bad.join(" "));
    const stored = num(`select coalesce(sum(amount), 0) from "Settlement" where "groupId"=${q(g)} and "payerId"=${q(F.id)}`);
    check(`${mode} after the races F's stored payments total exactly the 10 owed`, stored === 10, String(stored));
  }
}

async function doubleUndo() {
  const [A, B] = await users(2, "dbl");
  const g = await group("dbl", [B], A);
  const s = must(await settle(B, g, 41, B.id, A.id), "double undo settlement");
  const first = await undo(B, s.id);
  const second = await undo(B, s.id);
  check("sequential double undo -> 200 then 404 Payment not found, one activity",
    undone(first) && notFound(second) && deletedActs(g, 41) === 1, `${show(first)} | ${show(second)}`);

  const M = 6;
  const pairs = [];
  let badActs = 0;
  for (let i = 0; i < M; i++) {
    const amount = 50 + i + 0.25;
    const st = must(await settle(B, g, amount, B.id, A.id), "concurrent undo settlement");
    const rs = await Promise.all([undo(A, st.id), undo(B, st.id)]);
    pairs.push(rs.map((r) => r.status).sort().join(","));
    if (!rs.some(undone) || !rs.some(notFound)) pairs.push("bad-body");
    if (deletedActs(g, amount) !== 1) badActs++;
  }
  check(`concurrent undo by payer and receiver -> one 200 and one 404, never 500 (${M}/${M})`, pairs.every((p) => p === "200,404"), pairs.join(" "));
  check("concurrent undo -> exactly one SETTLEMENT_DELETED activity each time", badActs === 0, `wrong=${badActs}`);

  const [P, R] = await users(2, "dbs");
  const solo = must(await post(P, "/api/settlements", { groupId: null, amount: 61.75, payerId: P.id, receiverId: R.id }), "solo double");
  const rs = await Promise.all([undo(P, solo.id), undo(R, solo.id)]);
  check("concurrent solo undo -> one 200 and one 404, one activity",
    rs.map((r) => r.status).sort().join(",") === "200,404" && deletedActs(null, 61.75, P.id) === 1, rs.map(show).join(" | "));
}

async function readSidePrivacy() {
  const [A, B, C] = await users(3, "prv");
  const g = await group("prv", [B, C], A);
  const G = await addGuest(A, g, "Privacy Guest");
  must(await expense(B, g, 30, A.id, [{ userId: A.id, amount: 15 }, { userId: C.id, amount: 15 }]), "privacy expense");
  must(await expense(C, g, 12, G, [{ userId: G, amount: 6 }, { userId: B.id, amount: 6 }]), "privacy guest expense");
  must(await settle(B, g, 5, B.id, A.id), "privacy settlement");
  must(await settle(A, g, 3, G, C.id), "privacy guest settlement");
  for (const [n, u] of [["A", A], ["B", B], ["C", C]]) {
    const d = await detail(u, g);
    check(`group detail for ${n}: no expense or settlement row carries createdById`,
      !rowsHaveCreator(d?.expenses) && !rowsHaveCreator(d?.settlements) && !JSON.stringify(withoutTop(d, "createdById")).includes('"createdById"'));
    check(`group detail for ${n}: every expense row has boolean canManage and payer.isPlaceholder, every settlement boolean canUndo`,
      (d?.expenses ?? []).length === 2 && d.expenses.every((e) => typeof e.canManage === "boolean" && typeof e.payer?.isPlaceholder === "boolean") &&
        (d?.settlements ?? []).length === 2 && d.settlements.every((s) => typeof s.canUndo === "boolean" && typeof s.payer?.isPlaceholder === "boolean" && typeof s.receiver?.isPlaceholder === "boolean"));
    const summary = await get(u, `/api/groups/${g}/summary`);
    check(`group summary for ${n}: 200, no row lists and no createdById beyond the group's own`,
      summary.status === 200 && !("expenses" in (summary.json ?? {})) && !JSON.stringify(withoutTop(summary.json, "createdById")).includes('"createdById"'), show(summary));
    const feed = await get(u, `/api/groups/${g}/feed?limit=50`);
    const items = feed.json?.items ?? [];
    const byId = new Map([...(d?.expenses ?? []), ...(d?.settlements ?? [])].map((x) => [x.id, x]));
    check(`group feed for ${n}: no createdById, and canManage/canUndo match the detail for this viewer`,
      feed.status === 200 && items.length === 4 && !rowsHaveCreator(items) &&
        items.every((it) => (it.kind === "expense" ? it.canManage === byId.get(it.id)?.canManage : it.canUndo === byId.get(it.id)?.canUndo)),
      show(feed));
  }
  const manage = {};
  for (const [n, u] of [["A", A], ["B", B], ["C", C]]) {
    const d = await detail(u, g);
    manage[n] = d.expenses.map((e) => `${e.amount}:${e.canManage}`).sort().join(",") + "/" +
      d.settlements.map((s) => `${s.amount}:${s.canUndo}`).sort().join(",");
  }
  check("per-viewer flags follow the rules (expense 30 added by B, 12 by C; payment 5 B->A, 3 guest->C recorded by admin A)",
    manage.A === "12:false,30:false/3:true,5:true" && manage.B === "12:false,30:true/3:false,5:true" && manage.C === "12:true,30:false/3:true,5:false",
    JSON.stringify(manage));

  const [P, R, S] = await users(3, "prs");
  must(await soloExpense(R, 30, P.id, [{ userId: R.id, amount: 15 }, { userId: S.id, amount: 15 }]), "solo privacy expense");
  must(await post(S, "/api/settlements", { groupId: null, amount: 2, payerId: S.id, receiverId: P.id }), "solo privacy settlement");
  for (const [n, u] of [["payer", P], ["recorder", R], ["co-participant", S]]) {
    const d = (await get(u, "/api/groups/solo-transactions")).json;
    const summary = await get(u, "/api/groups/solo-transactions/summary");
    const feed = await get(u, "/api/groups/solo-transactions/feed?limit=50");
    check(`solo detail/summary/feed for the ${n}: no createdById anywhere`,
      !!d && !JSON.stringify(d).includes('"createdById"') && summary.status === 200 && !summary.text.includes('"createdById"') &&
        feed.status === 200 && !feed.text.includes('"createdById"'),
      `${summary.status} ${feed.status}`);
    check(`solo feed for the ${n}: expense items carry canManage, settlement items canUndo true`,
      (feed.json?.items ?? []).every((it) => (it.kind === "expense" ? typeof it.canManage === "boolean" : it.canUndo === true)), feed.text.slice(0, 200));
  }
  const sView = (await get(S, "/api/groups/solo-transactions")).json;
  check("solo co-participant S's whole detail never names the hidden recorder R", !JSON.stringify(sView ?? {}).includes(R.id));
}

async function undoRealtime() {
  const [A, B] = await users(2, "rt");
  const g = await group("rt", [B], A);
  const s = must(await settle(B, g, 7, B.id, A.id), "realtime settlement");
  const [P, R] = await users(2, "rts");
  const solo = must(await post(P, "/api/settlements", { groupId: null, amount: 7, payerId: P.id, receiverId: R.id }), "realtime solo");
  const sub = await subscribe([`group:${g}`, `user:${P.id}`, `user:${R.id}`]);
  try {
    await undo(A, s.id);
    await undo(R, solo.id);
    await pause(400);
    const has = (ch) => sub.got.some((m) => m.channel === ch && m.type === "SETTLEMENT_DELETED");
    check("group undo publishes SETTLEMENT_DELETED on group:<gid>", has(`group:${g}`), JSON.stringify(sub.got));
    check("solo undo publishes SETTLEMENT_DELETED on user:<payer> and user:<receiver>", has(`user:${P.id}`) && has(`user:${R.id}`), JSON.stringify(sub.got));
  } finally {
    await sub.close();
  }
}

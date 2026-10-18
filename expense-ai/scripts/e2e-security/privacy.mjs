import fs from "node:fs";
import { RUN, addMembers, call, check, createGroup, makeUser, q, sql } from "./lib.mjs";

const SERVER_LOG = process.env.E2E_SERVER_LOG ??
  "C:/Users/HP/AppData/Local/Temp/claude/d--SplitKaro-AI-expense-ai/458131fc-72fe-4aa5-8d01-e462831ca27f/tasks/bn2vj2xyy.output";

const logSize = () => { try { return fs.statSync(SERVER_LOG).size; } catch { return -1; } };
const logSince = (offset) => {
  if (offset < 0) return "";
  const buf = fs.readFileSync(SERVER_LOG);
  return buf.subarray(Math.min(offset, buf.length)).toString("utf8");
};

const member = (res, userId) => res.json?.members?.find((m) => m.userId === userId);
const upiOf = (res, userId) => member(res, userId)?.user?.upiId;
const hidden = (res, userId) => member(res, userId) !== undefined && upiOf(res, userId) === null;
const debtTo = (res, userId) => res.json?.debts?.find((d) => d.userId === userId)?.amount;
const show = (res, userId) => `status ${res.status}, upiId ${JSON.stringify(upiOf(res, userId))}`;

const findKey = (value, key) => {
  if (Array.isArray(value)) return value.some((v) => findKey(v, key));
  if (value && typeof value === "object") {
    return Object.entries(value).some(([k, v]) => k === key || findKey(v, key));
  }
  return false;
};
const isMessageBody = (res) => res.json && typeof res.json.message === "string" && !("error" in res.json);

const detail = (user, gid) => call(`/api/groups/${gid}`, { bearer: user.token });
const groupExpense = (actor, gid, paidById, splits, description) =>
  call("/api/expenses", {
    method: "POST", bearer: actor.token,
    body: { groupId: gid, amount: splits.reduce((s, x) => s + x.amount, 0), description, paidById, splits },
  });
const activityMessages = (gid, userId, type) =>
  sql(`select message from "Activity" where "groupId" ${gid === null ? "is null" : `= ${q(gid)}`} and "userId" = ${q(userId)} and type = ${q(type)}`);

export default async function run() {
  const logStart = logSize();
  const upi = (tag) => `${tag}${RUN}@oksbi`;

  const S = await makeUser("pv-s", { name: `Stranger ${RUN}`, upiId: upi("s") });
  const V = await makeUser("pv-v", { name: `Victim ${RUN}`, upiId: upi("v") });
  const W = await makeUser("pv-w", { name: `Watcher ${RUN}`, upiId: upi("w") });

  // PRIV-1 / ID-7: add-by-email must not unlock UPI IDs.
  const g1 = await createGroup(S, `sec-priv-${RUN}`);
  const add = await addMembers(S, g1, [V, W]);
  check("add members by email still works", add.status === 201, `status ${add.status}`);

  let sView = await detail(S, g1);
  check("viewer sees own upiId", sView.status === 200 && upiOf(sView, S.id) === upi("s"), show(sView, S.id));
  check("stranger who owes nobody gets victim upiId null", hidden(sView, V.id), show(sView, V.id));
  check("stranger who owes nobody gets other member upiId null", hidden(sView, W.id), show(sView, W.id));

  const wView0 = await detail(W, g1);
  check("added member sees own upiId", upiOf(wView0, W.id) === upi("w"), show(wView0, W.id));
  check("added member who owes nobody sees no other upiId", hidden(wView0, S.id) && hidden(wView0, V.id),
    `S ${JSON.stringify(upiOf(wView0, S.id))}, V ${JSON.stringify(upiOf(wView0, V.id))}`);

  const fake = await groupExpense(S, g1, V.id, [{ userId: S.id, amount: 50 }], "fake paid by victim");
  check("member can still record an expense paid by another member", fake.status === 201, `status ${fake.status}`);
  sView = await detail(S, g1);
  check("manufactured debt is reflected in debts", debtTo(sView, V.id) < -0.01, `debt ${debtTo(sView, V.id)}`);
  check("manufactured debt alone does not reveal upiId (victim never acted)", hidden(sView, V.id), show(sView, V.id));

  const own = await groupExpense(V, g1, V.id, [{ userId: V.id, amount: 10 }], "victim acts");
  check("victim can add an expense", own.status === 201, `status ${own.status}`);
  sView = await detail(S, g1);
  check("debtor sees payee upiId once payee has acted", upiOf(sView, V.id) === upi("v"), show(sView, V.id));
  check("debtor still gets non-payee upiId null", hidden(sView, W.id), show(sView, W.id));
  const wView1 = await detail(W, g1);
  check("non-debtor does not see acted member's upiId", hidden(wView1, V.id), show(wView1, V.id));
  const vView = await detail(V, g1);
  check("creditor does not see debtor's upiId", hidden(vView, S.id), show(vView, S.id));
  check("creditor sees own upiId", upiOf(vView, V.id) === upi("v"), show(vView, V.id));

  const guestAdd = await call(`/api/groups/${g1}/members/placeholder`, { method: "POST", bearer: S.token, body: { name: `Guest ${RUN}` } });
  const guestId = guestAdd.json?.members?.[0]?.userId;
  check("guest can be added", guestAdd.status === 201 && !!guestId, `status ${guestAdd.status}`);
  if (guestId) {
    sql(`update "User" set "upiId" = ${q(upi("g"))} where id = ${q(guestId)} and "isPlaceholder" = true`);
    // A guest can't act through the API; a row stands in so only the guest rule can hide it.
    sql(`insert into "Activity" (id, type, message, "groupId", "userId", "createdAt") values (gen_random_uuid(), 'EXPENSE_ADDED', 'guest stand-in', ${q(g1)}, ${q(guestId)}, now())`);
    const gExp = await groupExpense(S, g1, guestId, [{ userId: S.id, amount: 20 }], "paid by guest");
    sView = await detail(S, g1);
    check("guest upiId is always null", gExp.status === 201 && hidden(sView, guestId), show(sView, guestId));
  }

  const settle = await call("/api/settlements", { method: "POST", bearer: S.token, body: { groupId: g1, amount: 50, payerId: S.id, receiverId: V.id } });
  check("group settlement create still 201", settle.status === 201, `status ${settle.status}`);
  check("settlement create body has no payer/receiver email (PRIV-3)",
    settle.status === 201 && !findKey(settle.json, "email") && !!settle.json?.payer?.name,
    settle.text.slice(0, 160));
  sView = await detail(S, g1);
  check("after settling up, payee upiId is hidden again", hidden(sView, V.id), show(sView, V.id));

  // ID-9: members POST error text must not echo emails.
  const ghost = `ghost-${RUN}@nowhere.test`;
  const missing = await call(`/api/groups/${g1}/members`, { method: "POST", bearer: S.token, body: { emails: [ghost] } });
  check("unknown email -> 404 without the email in message",
    missing.status === 404 && isMessageBody(missing) && !missing.json.message.includes(ghost), `${missing.status} ${missing.text.slice(0, 120)}`);
  const dup = await addMembers(S, g1, [V]);
  check("already-member -> 400 without the email in message",
    dup.status === 400 && isMessageBody(dup) && !dup.json.message.includes(V.email), `${dup.status} ${dup.text.slice(0, 120)}`);

  const many = (n) => Array.from({ length: n }, (_, i) => `cap${i}-${RUN}@nowhere.test`);
  const over = await call(`/api/groups/${g1}/members`, { method: "POST", bearer: S.token, body: { emails: many(26) } });
  check("26 emails in one add -> 400", over.status === 400 && isMessageBody(over), `status ${over.status}`);
  const atCap = await call(`/api/groups/${g1}/members`, { method: "POST", bearer: S.token, body: { emails: many(25) } });
  check("25 emails in one add is not rejected by the cap", atCap.status === 404, `status ${atCap.status}`);

  // PRIV-4: a null name must never put the email into Activity.message.
  const N = await makeUser("pv-n", { name: null });
  const addN = await addMembers(S, g1, [N]);
  check("adding a nameless member works", addN.status === 201, `status ${addN.status}`);
  const addedMsg = activityMessages(g1, S.id, "MEMBER_ADDED");
  check("MEMBER_ADDED message does not embed the added member's email", addedMsg !== "" && !addedMsg.includes(N.email), addedMsg.slice(0, 160));
  const nExp = await groupExpense(N, g1, N.id, [{ userId: N.id, amount: 5 }], "nameless snack");
  const nExpMsg = activityMessages(g1, N.id, "EXPENSE_ADDED");
  check("nameless actor: group EXPENSE_ADDED message has no email", nExp.status === 201 && nExpMsg !== "" && !nExpMsg.includes(N.email), nExpMsg.slice(0, 160));
  const nSolo = await call("/api/expenses", {
    method: "POST", bearer: N.token,
    body: { groupId: null, amount: 20, description: "nameless solo", paidById: N.id, splits: [{ userId: N.id, amount: 10 }, { userId: S.id, amount: 10 }] },
  });
  const nSoloMsg = activityMessages(null, N.id, "EXPENSE_ADDED");
  check("nameless actor: solo EXPENSE_ADDED message has no email", nSolo.status === 201 && nSoloMsg !== "" && !nSoloMsg.includes(N.email), nSoloMsg.slice(0, 160));
  const leave = await call(`/api/groups/${g1}/leave`, { method: "POST", bearer: N.token });
  check("settled member can still leave", leave.status === 200, `status ${leave.status}`);
  const leftMsg = activityMessages(g1, N.id, "MEMBER_LEFT");
  check("nameless actor: MEMBER_LEFT message has no email", leftMsg !== "" && !leftMsg.includes(N.email), leftMsg.slice(0, 160));

  // PRIV-2: someone who joins later must not get emails from the activity feed.
  const legacyEmail = `legacy-${RUN}@nowhere.test`;
  sql(`insert into "Activity" (id, type, message, metadata, "groupId", "userId", "createdAt") values (gen_random_uuid(), 'MEMBER_ADDED', ${q(`${legacyEmail} added someone`)}, ${q(JSON.stringify({ addedUserEmail: legacyEmail }))}::jsonb, ${q(g1)}, ${q(S.id)}, now())`);
  const J = await makeUser("pv-j", { name: `Joiner ${RUN}` });
  const addJ = await addMembers(S, g1, [J]);
  check("late joiner can be added", addJ.status === 201, `status ${addJ.status}`);
  const feed = await call("/api/activities", { bearer: J.token });
  const rows = Array.isArray(feed.json) ? feed.json.filter((a) => a.groupId === g1) : [];
  check("activities 200 with the group's rows", feed.status === 200 && rows.length >= 5, `status ${feed.status}, rows ${rows.length}`);
  check("activity rows have no user.email", rows.length > 0 && rows.every((a) => a.user && !("email" in a.user)), JSON.stringify(rows[0]?.user));
  check("activity rows keep user.name", rows.some((a) => a.user?.name === `Stranger ${RUN}`));
  check("activity metadata has no addedUserEmails/addedUserEmail",
    rows.length > 0 && !findKey(rows.map((a) => a.metadata), "addedUserEmails") && !findKey(rows.map((a) => a.metadata), "addedUserEmail"));
  check("EXPENSE_ADDED metadata.amount is kept", rows.some((a) => a.type === "EXPENSE_ADDED" && a.metadata?.amount === 50));
  check("late joiner's feed has no email of a member who left before they joined", !feed.text.includes(N.email));
  check("legacy email in stored activity message is redacted on read", feed.status === 200 && !feed.text.includes(legacyEmail));
  check("late joiner's feed has no other member's email",
    ![S.email, V.email, W.email].some((e) => feed.text.includes(e)));

  // PRIV-3: legacy list routes must not return emails.
  const expList = await call(`/api/groups/${g1}/expenses`, { bearer: W.token });
  check("group expenses list still 200 with payer names",
    expList.status === 200 && Array.isArray(expList.json) && expList.json.some((e) => e.payer?.name === `Victim ${RUN}`), `status ${expList.status}`);
  check("group expenses list has no payer/split emails", expList.status === 200 && !findKey(expList.json, "email"), expList.text.slice(0, 160));
  const legacySettle = guestId
    ? await call(`/api/groups/${g1}/settlements`, { method: "POST", bearer: S.token, body: { amount: 20, payerId: S.id, receiverId: guestId } })
    : null;
  check("legacy group settlement create has no emails",
    legacySettle?.status === 201 && !findKey(legacySettle.json, "email"), `${legacySettle?.status} ${legacySettle?.text.slice(0, 160)}`);
  const setList = await call(`/api/groups/${g1}/settlements`, { bearer: W.token });
  check("group settlements list still 200", setList.status === 200 && Array.isArray(setList.json) && setList.json.length >= 1, `status ${setList.status}`);
  check("group settlements list has no payer/receiver emails", setList.status === 200 && !findKey(setList.json, "email"), setList.text.slice(0, 160));

  // simplifyDebts: Y owes X, Z owes Y -> simplified Z pays X directly.
  const X = await makeUser("pv-x", { name: `Xavier ${RUN}`, upiId: upi("x") });
  const Y = await makeUser("pv-y", { name: `Yash ${RUN}`, upiId: upi("y") });
  const Z = await makeUser("pv-z", { name: `Zara ${RUN}`, upiId: upi("z") });
  const g2 = await createGroup(X, `sec-priv-simplify-${RUN}`);
  await addMembers(X, g2, [Y, Z]);
  await groupExpense(X, g2, X.id, [{ userId: Y.id, amount: 30 }], "x pays for y");
  await groupExpense(Y, g2, Y.id, [{ userId: Z.id, amount: 30 }], "y pays for z");
  let zView = await detail(Z, g2);
  check("pairwise: debtor sees the member they owe", upiOf(zView, Y.id) === upi("y"), show(zView, Y.id));
  check("pairwise: debtor gets upiId null for a member they don't owe", hidden(zView, X.id), show(zView, X.id));
  const simp = await call(`/api/groups/${g2}`, { method: "PUT", bearer: X.token, body: { simplifyDebts: true } });
  check("admin can enable simplifyDebts", simp.status === 200, `status ${simp.status}`);
  zView = await detail(Z, g2);
  check("simplified: debtor's transfer goes to X", debtTo(zView, X.id) < -0.01 && debtTo(zView, Y.id) === undefined,
    JSON.stringify(zView.json?.debts));
  check("simplified: debtor sees the payee of their simplified transfer", upiOf(zView, X.id) === upi("x"), show(zView, X.id));
  check("simplified: pairwise-only creditor's upiId is null", hidden(zView, Y.id), show(zView, Y.id));
  const yView = await detail(Y, g2);
  check("simplified: member with no outgoing transfer sees no other upiId", hidden(yView, X.id) && hidden(yView, Z.id),
    `X ${JSON.stringify(upiOf(yView, X.id))}, Z ${JSON.stringify(upiOf(yView, Z.id))}`);

  // PRIV-5: individual payments must not introduce co-participants to each other.
  const P = await makeUser("pv-p", { name: `Payer ${RUN}` });
  const B = await makeUser("pv-b", { name: `Bina ${RUN}` });
  const C = await makeUser("pv-c", { name: `Chetan ${RUN}` });
  const solo = await call("/api/expenses", {
    method: "POST", bearer: P.token,
    body: { groupId: null, amount: 300, description: "solo trio", paidById: P.id, splits: [P, B, C].map((u) => ({ userId: u.id, amount: 100 })) },
  });
  check("solo expense with several real users still 201", solo.status === 201, `status ${solo.status}`);
  const bSolo = await call("/api/groups/solo-transactions", { bearer: B.token });
  const bExp = bSolo.json?.expenses?.find((e) => e.id === solo.json?.id);
  check("participant still sees the payment with its full amount", bSolo.status === 200 && bExp?.amount === 300, `status ${bSolo.status}, amount ${bExp?.amount}`);
  check("participant still owes the payer their share", Math.abs((debtTo(bSolo, P.id) ?? 0) + 100) < 0.01, `debt ${debtTo(bSolo, P.id)}`);
  check("participant does not get a co-participant's split", !!bExp && !bExp.splits?.some((s) => s.userId === C.id));
  check("participant's members omit the co-participant", bSolo.status === 200 && !bSolo.json?.members?.some((m) => m.userId === C.id));
  check("participant's solo detail has no co-participant email", bSolo.status === 200 && !bSolo.text.includes(C.email));
  check("participant's solo detail has no payer email", !!bExp && bExp.payer && !("email" in bExp.payer), JSON.stringify(bExp?.payer));
  const bFriends = await call("/api/friends", { bearer: B.token });
  check("participant's friends include the payer", bFriends.status === 200 && bFriends.json?.some?.((f) => f.id === P.id), `status ${bFriends.status}`);
  check("participant's friends omit the co-participant", bFriends.status === 200 && !bFriends.json?.some?.((f) => f.id === C.id));
  const pSolo = await call("/api/groups/solo-transactions", { bearer: P.token });
  const pExp = pSolo.json?.expenses?.find((e) => e.id === solo.json?.id);
  check("payer still sees every split", pExp?.splits?.length === 3, `splits ${pExp?.splits?.length}`);
  check("payer is still owed by both", Math.abs((debtTo(pSolo, B.id) ?? 0) - 100) < 0.01 && Math.abs((debtTo(pSolo, C.id) ?? 0) - 100) < 0.01);
  const pFriends = await call("/api/friends", { bearer: P.token });
  check("payer's friends include both participants",
    pFriends.status === 200 && [B, C].every((u) => pFriends.json?.some?.((f) => f.id === u.id)));

  // PRIV-5 in the activity feed: a non-payer must not learn co-participant ids or a third-party recorder.
  const soloRow = (res, description) =>
    Array.isArray(res.json) ? res.json.find((a) => a.groupId === null && a.type === "EXPENSE_ADDED" && a.metadata?.description === description) : undefined;
  const bFeed = await call("/api/activities", { bearer: B.token });
  const bTrio = soloRow(bFeed, "solo trio");
  check("non-payer's feed still has the solo payment row", bFeed.status === 200 && !!bTrio, `status ${bFeed.status}`);
  check("non-payer's feed row has no co-participant id in metadata",
    !!bTrio && !JSON.stringify(bTrio.metadata).includes(C.id) && JSON.stringify(bTrio.metadata.splitUserIds) === JSON.stringify([B.id]),
    JSON.stringify(bTrio?.metadata));
  check("non-payer's feed row keeps the payer's name when the payer recorded it", bTrio?.message === `Payer ${RUN} added "solo trio"`, bTrio?.message);
  const pFeed = await call("/api/activities", { bearer: P.token });
  const pTrio = soloRow(pFeed, "solo trio");
  check("payer's feed row keeps every split user id", pTrio?.metadata?.splitUserIds?.length === 3, JSON.stringify(pTrio?.metadata));

  const byC = await call("/api/expenses", {
    method: "POST", bearer: C.token,
    body: { groupId: null, amount: 90, description: "recorded by chetan", paidById: P.id, splits: [P, B, C].map((u) => ({ userId: u.id, amount: 30 })) },
  });
  check("co-participant can record a payment someone else paid", byC.status === 201, `status ${byC.status}`);
  const bFeed2 = await call("/api/activities", { bearer: B.token });
  const bByC = soloRow(bFeed2, "recorded by chetan");
  check("non-payer sees a third party's solo row", bFeed2.status === 200 && !!bByC, `status ${bFeed2.status}`);
  check("third-party recorder is anonymised in the non-payer's row",
    !!bByC && bByC.message === `Someone added "recorded by chetan"` && bByC.user?.name === null && bByC.userId === null,
    JSON.stringify({ message: bByC?.message, user: bByC?.user, userId: bByC?.userId }));
  check("non-payer's feed has no third-party recorder name or id",
    bFeed2.status === 200 && !bFeed2.text.includes(C.id) && !bFeed2.text.includes(`Chetan ${RUN}`));
  const pByC = soloRow(await call("/api/activities", { bearer: P.token }), "recorded by chetan");
  check("payer still sees who recorded the payment", pByC?.message === `Chetan ${RUN} added "recorded by chetan"` && pByC?.userId === C.id, pByC?.message);
  const cByC = soloRow(await call("/api/activities", { bearer: C.token }), "recorded by chetan");
  check("recorder sees their own row with their name", cByC?.message === `Chetan ${RUN} added "recorded by chetan"` && cByC?.userId === C.id, cByC?.message);

  // A payer who has no split still sees a payment someone else recorded for them.
  // A fresh payer: the create fan-out skips a payer outside the split (Q11), so a cached feed would hide the row.
  const P2 = await makeUser("pv-p2", { name: `Pranav ${RUN}` });
  const forOthers = await call("/api/expenses", {
    method: "POST", bearer: B.token,
    body: { groupId: null, amount: 80, description: "paid for others", paidById: P2.id, splits: [B, C].map((u) => ({ userId: u.id, amount: 40 })) },
  });
  check("recording a payment whose payer has no split -> 201", forOthers.status === 201, `status ${forOthers.status}`);
  const pForOthers = soloRow(await call("/api/activities", { bearer: P2.token }), "paid for others");
  check("payer outside the split sees the row", !!pForOthers);
  check("payer outside the split gets every split user id and the recorder",
    JSON.stringify([...(pForOthers?.metadata?.splitUserIds ?? [])].sort()) === JSON.stringify([B.id, C.id].sort()) &&
      pForOthers?.message === `Bina ${RUN} added "paid for others"` && pForOthers?.userId === B.id,
    JSON.stringify({ message: pForOthers?.message, metadata: pForOthers?.metadata }));

  // A guest cannot sign in, so the guest's owner acts as the payer of what the guest paid.
  const O = await makeUser("pv-go", { name: `Owner ${RUN}` });
  const Rr = await makeUser("pv-gr", { name: `Realist ${RUN}` });
  const guestRes = await call("/api/solo/guests", { method: "POST", bearer: O.token, body: { name: `Gita ${RUN}` } });
  const G = guestRes.json?.guest?.id;
  check("owner creates a solo guest", guestRes.status === 201 && !!G, `status ${guestRes.status}`);
  const guestPaid = await call("/api/expenses", {
    method: "POST", bearer: O.token,
    body: { groupId: null, amount: 900, description: "guest paid trio", paidById: G, splits: [O.id, G, Rr.id].map((userId) => ({ userId, amount: 300 })) },
  });
  check("owner records a guest-paid payment including a real user", guestPaid.status === 201, `status ${guestPaid.status}`);
  const oSolo = await call("/api/groups/solo-transactions", { bearer: O.token });
  const oExp = oSolo.json?.expenses?.find((e) => e.id === guestPaid.json?.id);
  check("guest's owner gets every split of the guest-paid payment", oExp?.splits?.length === 3, `splits ${oExp?.splits?.length}`);
  check("guest's owner is told they act as payer", oExp?.youActAsPayer === true, JSON.stringify(oExp?.youActAsPayer));
  check("guest-paid payment is listed once for the owner",
    oSolo.json?.expenses?.filter((e) => e.id === guestPaid.json?.id).length === 1);
  check("guest's owner still owes the guest their own share", Math.abs((debtTo(oSolo, G) ?? 0) + 300) < 0.01, `debt ${debtTo(oSolo, G)}`);
  check("guest's owner owes nothing to and is owed nothing by the real participant", debtTo(oSolo, Rr.id) === undefined, `debt ${debtTo(oSolo, Rr.id)}`);
  check("owner's solo detail has no placeholderOwnerId or participant email",
    !findKey(oSolo.json, "placeholderOwnerId") && !oSolo.text.includes(Rr.email));
  const rSolo = await call("/api/groups/solo-transactions", { bearer: Rr.token });
  const rExp = rSolo.json?.expenses?.find((e) => e.id === guestPaid.json?.id);
  check("real participant still sees only their own split", rExp?.splits?.length === 1 && rExp.splits[0].userId === Rr.id,
    JSON.stringify(rExp?.splits?.map((x) => x.userId)));
  check("real participant is not told they act as payer", rExp?.youActAsPayer === false, JSON.stringify(rExp?.youActAsPayer));
  check("real participant owes the guest their share", Math.abs((debtTo(rSolo, G) ?? 0) + 300) < 0.01, `debt ${debtTo(rSolo, G)}`);
  check("real participant's solo detail omits the owner and has no placeholderOwnerId",
    !rSolo.json?.members?.some((m) => m.userId === O.id) && !findKey(rSolo.json, "placeholderOwnerId"));
  const rGuestRow = soloRow(await call("/api/activities", { bearer: Rr.token }), "guest paid trio");
  check("real participant's feed row stays trimmed and anonymised",
    JSON.stringify(rGuestRow?.metadata?.splitUserIds) === JSON.stringify([Rr.id]) && rGuestRow?.message === `Someone added "guest paid trio"` && rGuestRow?.userId === null,
    JSON.stringify({ message: rGuestRow?.message, metadata: rGuestRow?.metadata }));
  const oGuestRow = soloRow(await call("/api/activities", { bearer: O.token }), "guest paid trio");
  check("guest's owner's feed row keeps every split user id", oGuestRow?.metadata?.splitUserIds?.length === 3, JSON.stringify(oGuestRow?.metadata));
  const rFriends = await call("/api/friends", { bearer: Rr.token });
  check("real participant's friends omit the guest's owner and the guest",
    rFriends.status === 200 && !rFriends.json?.some?.((f) => f.id === O.id || f.id === G), JSON.stringify(rFriends.json));
  const oFriends = await call("/api/friends", { bearer: O.token });
  check("guest's owner's friends include the real participant and never the guest",
    oFriends.status === 200 && oFriends.json?.some?.((f) => f.id === Rr.id) && !oFriends.json?.some?.((f) => f.id === G));
  check("friends entries carry no placeholderOwnerId", !findKey(oFriends.json, "placeholderOwnerId") && !findKey(rFriends.json, "placeholderOwnerId"));

  // Email redaction targets legacy actor names, never quoted user text.
  const emailish = `Team lunch@Cafe.Delhi ${RUN}`;
  const quoted = await call("/api/expenses", {
    method: "POST", bearer: P.token,
    body: { groupId: null, amount: 20, description: emailish, paidById: P.id, splits: [{ userId: P.id, amount: 10 }, { userId: B.id, amount: 10 }] },
  });
  const pQuoted = soloRow(await call("/api/activities", { bearer: P.token }), emailish);
  check("email-looking text inside a quoted description is shown unchanged",
    quoted.status === 201 && pQuoted?.message === `Payer ${RUN} added "${emailish}"`, pQuoted?.message);
  const legacyActor = `legacy-actor-${RUN}@nowhere.test`;
  sql(`insert into "Activity" (id, type, message, metadata, "groupId", "userId", "createdAt") values (gen_random_uuid(), 'EXPENSE_ADDED', ${q(`${legacyActor} added "old dinner"`)}, ${q(JSON.stringify({ amount: 1, description: "old dinner" }))}::jsonb, ${q(g2)}, ${q(X.id)}, now())`);
  const zFeed = await call("/api/activities", { bearer: Z.token });
  const legacyRow = Array.isArray(zFeed.json) ? zFeed.json.find((a) => a.groupId === g2 && a.metadata?.description === "old dinner") : undefined;
  check("legacy actor email before a quoted description is still redacted",
    legacyRow?.message === `Someone added "old dinner"` && !zFeed.text.includes(legacyActor), legacyRow?.message);

  // Rate limit on add-by-email: every attempt counts, including unknown emails.
  const R = await makeUser("pv-r", { name: `Rater ${RUN}` });
  const gr = await createGroup(R, `sec-priv-rate-${RUN}`);
  const statuses = [];
  for (let i = 0; i < 31; i++) {
    const res = await call(`/api/groups/${gr}/members`, { method: "POST", bearer: R.token, body: { emails: [`rate${i}-${RUN}@nowhere.test`] } });
    statuses.push(res.status);
    if (res.status === 429) {
      check("rate-limited add returns { message }", isMessageBody(res), res.text.slice(0, 120));
      break;
    }
  }
  check("first 10 add attempts are not rate-limited", statuses.slice(0, 10).every((s) => s !== 429), statuses.join(","));
  check("add-by-email is rate-limited within 31 attempts", statuses.includes(429), `last ${statuses.at(-1)} after ${statuses.length}`);

  const log = logSince(logStart);
  const canaries = [upi("s"), upi("v"), upi("w"), upi("x"), upi("y"), upi("z"), ghost, legacyEmail, `cap0-${RUN}`, `rate0-${RUN}`];
  check("server log readable", logStart >= 0);
  check("server log has none of this run's UPI IDs or probe emails", !canaries.some((c) => log.includes(c)),
    canaries.filter((c) => log.includes(c)).join(","));
}

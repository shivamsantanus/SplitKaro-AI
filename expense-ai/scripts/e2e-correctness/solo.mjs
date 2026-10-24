// Phase 4 "solo" area: individual payments (create/edit/delete fan-out, adder-only edit/delete,
// delete/put races) and the /api/activities feed for individual payments.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { RUN, addMembers, call, check, createGroup, makeUser, q, redis, sql } from "../e2e-security/lib.mjs";

const NOT_YOURS = "Only the person who added this expense can change it";
const notYours = (res) => res.status === 403 && res.json?.message === NOT_YOURS && res.json?.code === "EXPENSE_NOT_YOURS";
const ITERATIONS = 7;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const EVENT_SETTLE_MS = 400;
const PG_PORT = process.env.E2E_PG_PORT ?? "55432";
const HOLD_MS = 2500;
const SECOND_REQUEST_DELAY_MS = 600;

const soloPost = (user, body) => call("/api/expenses", { method: "POST", bearer: user.token, body: { groupId: null, ...body } });
const soloPut = (user, id, body) => call(`/api/expenses/${id}`, { method: "PUT", bearer: user.token, body });
const soloDelete = (user, id) => call(`/api/expenses/${id}`, { method: "DELETE", bearer: user.token });
const expenseExists = (id) => sql(`select count(*) from "Expense" where id = ${q(id)}`) === "1";
const splitCount = (id) => Number(sql(`select count(*) from "ExpenseSplit" where "expenseId" = ${q(id)}`));
const activityCount = (type, description) =>
  Number(sql(`select count(*) from "Activity" where type = ${q(type)} and "groupId" is null and metadata->>'description' = ${q(description)}`));
const storedParticipantIds = (type, description) => {
  const raw = sql(`select coalesce(metadata->'participantIds', 'null'::jsonb)::text from "Activity" where type = ${q(type)} and "groupId" is null and metadata->>'description' = ${q(description)} order by "createdAt" desc limit 1`);
  try { return JSON.parse(raw); } catch { return null; }
};
const sameSet = (list, expected) =>
  Array.isArray(list) && list.length === new Set(list).size && list.length === expected.length && expected.every((id) => list.includes(id));

const CACHE_KEYS = (uid) => [`group:solo-transactions:${uid}`, `activities:${uid}`, `friends:${uid}`, `groups:${uid}:active`];
async function warmCaches(user) {
  await call("/api/groups/solo-transactions", { bearer: user.token });
  await call("/api/activities", { bearer: user.token });
  await call("/api/friends", { bearer: user.token });
  await call("/api/groups", { bearer: user.token });
}

async function feed(r, user) {
  await r.del(`activities:${user.id}`);
  const res = await call("/api/activities", { bearer: user.token });
  return { status: res.status, rows: Array.isArray(res.json) ? res.json : [] };
}
const findRow = (rows, type, description) => rows.find((a) => a.type === type && a.metadata?.description === description);
const leaksEmail = (row, users) => {
  const text = JSON.stringify(row ?? {});
  return text.includes("@") && users.some((u) => text.toLowerCase().includes(u.email));
};

export default async function run() {
  const r = await redis();
  const sub = r.duplicate();
  sub.on("error", () => {});
  await sub.connect();
  const events = [];
  const onMessage = (msg, ch) => {
    let type = null;
    try { type = JSON.parse(msg).type; } catch {}
    events.push({ ch, type });
  };
  // dev-redis has no PSUBSCRIBE, so each user channel is subscribed explicitly.
  const watch = (...users) => sub.subscribe(users.map((u) => `user:${u.id}`), onMessage);
  const resetEvents = () => { events.length = 0; };
  const eventCount = (user, type) => events.filter((e) => e.ch === `user:${user.id}` && e.type === type).length;

  try {
    await q11(r, watch, resetEvents, eventCount);
    await adderOnlyDelete();
    await deleteRace();
    await putDeleteRace();
    await lockedReadRaces();
    await payerSwitchedWhileLocked();
    await legacyValuesOnEdit();
    await payerAbsorbsRemainder();
    await onePaisaSoloBalance(r);
    await legacyHalfPaisaSoloBalance(r);
    await activityFeed(r);
    await legacyOrphanGuestPayer();
  } finally {
    await sub.unsubscribe().catch(() => {});
    await sub.quit().catch(() => {});
  }
}

async function q11(r, watch, resetEvents, eventCount) {
  const A = await makeUser("solo-q11-a", { name: `Asha ${RUN}` });
  const B = await makeUser("solo-q11-b", { name: `Bala ${RUN}` });
  const C = await makeUser("solo-q11-c", { name: `Chet ${RUN}` });
  const D = await makeUser("solo-q11-d", { name: `Dev ${RUN}` });
  const Z = await makeUser("solo-q11-z", { name: `Zoya ${RUN}` });
  await watch(A, B, C, D, Z);

  // q11-solo-post-misses-payer: B records "A paid for me"; A is neither the caller nor in splits.
  await warmCaches(A);
  const warmed = await Promise.all(CACHE_KEYS(A.id).map((k) => r.exists(k)));
  check("Q11 precondition: payer A's solo/activities/friends/groups caches are warm", warmed.every(Boolean), `exists=${warmed.join(",")}`);
  resetEvents();
  const desc = `q11 A paid for B ${RUN}`;
  const created = await soloPost(B, { amount: 100, description: desc, paidById: A.id, splits: [{ userId: B.id, amount: 100 }] });
  check("solo POST by B with paidById=A (A paid for me) -> 201", created.status === 201, `${created.status} ${created.text.slice(0, 120)}`);
  await pause(EVENT_SETTLE_MS);
  check("solo POST: payer A (not caller, not in splits) gets EXPENSE_ADDED on user:<A>", eventCount(A, "EXPENSE_ADDED") === 1, `count=${eventCount(A, "EXPENSE_ADDED")}`);
  check("solo POST: caller B gets exactly one EXPENSE_ADDED", eventCount(B, "EXPENSE_ADDED") === 1, `count=${eventCount(B, "EXPENSE_ADDED")}`);
  for (const key of CACHE_KEYS(A.id)) {
    const k = key.replace(A.id, "<A>");
    check(`solo POST: payer A's cache key ${k} is deleted before the response`, (await r.exists(key)) === 0);
  }
  const detailA = await call("/api/groups/solo-transactions", { bearer: A.token });
  check("solo POST: payer A's GET /api/groups/solo-transactions lists the new payment immediately",
    detailA.status === 200 && (detailA.json?.expenses ?? []).some((e) => e.id === created.json?.id), `status=${detailA.status}`);
  const storedA = sql(`select "paidById" || '|' || amount from "Expense" where id = ${q(created.json?.id ?? "")}`);
  check("solo POST (A paid for me): stored paidById=A, amount=100", storedA === `${A.id}|100`, storedA);

  // Edge: payer == caller and payer also in splits -> deduped, one event each.
  resetEvents();
  const dedupe = await soloPost(A, { amount: 100, description: `q11 dedupe ${RUN}`, paidById: A.id, splits: [{ userId: A.id, amount: 50 }, { userId: B.id, amount: 50 }] });
  await pause(EVENT_SETTLE_MS);
  check("solo POST payer==caller and in splits -> 201", dedupe.status === 201, `${dedupe.status}`);
  check("solo POST payer==caller: caller A gets exactly one EXPENSE_ADDED (deduped)", eventCount(A, "EXPENSE_ADDED") === 1, `count=${eventCount(A, "EXPENSE_ADDED")}`);
  check("solo POST payer==caller: split user B gets exactly one EXPENSE_ADDED", eventCount(B, "EXPENSE_ADDED") === 1, `count=${eventCount(B, "EXPENSE_ADDED")}`);

  // Edge: a 0 split still counts as a participant.
  await warmCaches(Z);
  resetEvents();
  const zero = await soloPost(A, { amount: 100, description: `q11 zero split ${RUN}`, splits: [{ userId: A.id, amount: 100 }, { userId: Z.id, amount: 0 }] });
  await pause(EVENT_SETTLE_MS);
  check("solo POST with a 0 split for Z -> 201", zero.status === 201, `${zero.status} ${zero.text.slice(0, 120)}`);
  check("solo POST: participant Z with a 0 split gets EXPENSE_ADDED", eventCount(Z, "EXPENSE_ADDED") === 1, `count=${eventCount(Z, "EXPENSE_ADDED")}`);
  check("solo POST: participant Z's activities cache is deleted", (await r.exists(`activities:${Z.id}`)) === 0);

  // Q11 PUT: old (B, C) and new (D) participants all notified and cleared.
  const editDesc = `q11 edit ${RUN}`;
  const toEdit = await soloPost(A, { amount: 90, description: editDesc, splits: [{ userId: A.id, amount: 30 }, { userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }] });
  await Promise.all([warmCaches(B), warmCaches(C), warmCaches(D)]);
  resetEvents();
  const edited = await soloPut(A, toEdit.json?.id, { amount: 90, description: editDesc, splits: [{ userId: A.id, amount: 45 }, { userId: D.id, amount: 45 }] });
  await pause(EVENT_SETTLE_MS);
  check("solo PUT by payer replacing B,C with D -> 200", edited.status === 200, `${edited.status} ${edited.text.slice(0, 120)}`);
  for (const [label, u] of [["payer A", A], ["removed B", B], ["removed C", C], ["added D", D]]) {
    check(`solo PUT: ${label} gets EXPENSE_UPDATED`, eventCount(u, "EXPENSE_UPDATED") === 1, `count=${eventCount(u, "EXPENSE_UPDATED")}`);
  }
  for (const [label, u] of [["removed B", B], ["added D", D]]) {
    const left = [];
    for (const key of CACHE_KEYS(u.id)) if (await r.exists(key)) left.push(key.replace(u.id, "<id>"));
    check(`solo PUT: ${label}'s solo/activities/friends/groups caches are deleted`, left.length === 0, left.join(","));
  }
  const storedSplits = sql(`select string_agg("userId" || ':' || amount, ',' order by amount, "userId") from "ExpenseSplit" where "expenseId" = ${q(toEdit.json?.id ?? "")}`);
  check("solo PUT: stored splits are exactly A:45 and D:45", storedSplits.split(",").sort().join(",") === [`${A.id}:45`, `${D.id}:45`].sort().join(","), storedSplits);

  // Q11 DELETE: every participant notified and cleared.
  const toDelete = await soloPost(A, { amount: 60, description: `q11 delete ${RUN}`, splits: [{ userId: A.id, amount: 20 }, { userId: B.id, amount: 20 }, { userId: C.id, amount: 20 }] });
  await Promise.all([warmCaches(B), warmCaches(C)]);
  resetEvents();
  const deleted = await soloDelete(A, toDelete.json?.id);
  await pause(EVENT_SETTLE_MS);
  check("solo DELETE by payer -> 200", deleted.status === 200, `${deleted.status}`);
  for (const [label, u] of [["payer A", A], ["participant B", B], ["participant C", C]]) {
    check(`solo DELETE: ${label} gets EXPENSE_DELETED`, eventCount(u, "EXPENSE_DELETED") === 1, `count=${eventCount(u, "EXPENSE_DELETED")}`);
  }
  for (const [label, u] of [["participant B", B], ["participant C", C]]) {
    const left = [];
    for (const key of CACHE_KEYS(u.id)) if (await r.exists(key)) left.push(key.replace(u.id, "<id>"));
    check(`solo DELETE: ${label}'s solo/activities/friends/groups caches are deleted`, left.length === 0, left.join(","));
  }
}

async function adderOnlyDelete() {
  const A = await makeUser("solo-del-a", { name: `Arun ${RUN}` });
  const B = await makeUser("solo-del-b", { name: `Bina ${RUN}` });
  const X = await makeUser("solo-del-x", { name: `Xavi ${RUN}` });
  const O = await makeUser("solo-del-owner", { name: `Omar ${RUN}` });
  const P = await makeUser("solo-del-p", { name: `Priya ${RUN}` });

  const desc = `del shared ${RUN}`;
  const shared = await soloPost(A, { amount: 100, description: desc, splits: [{ userId: A.id, amount: 50 }, { userId: B.id, amount: 50 }] });
  const id = shared.json?.id;
  check("solo POST A pays 100 split 50/50 with B -> 201", shared.status === 201, `${shared.status}`);

  const unauth = await call(`/api/expenses/${id}`, { method: "DELETE" });
  check("solo DELETE without auth -> 401, row kept", unauth.status === 401 && expenseExists(id), `${unauth.status}`);

  const putB = await soloPut(B, id, { amount: 100, description: desc, splits: [{ userId: B.id, amount: 100 }] });
  check("solo PUT by a participant who did not add it -> 403 EXPENSE_NOT_YOURS", notYours(putB), `${putB.status} ${putB.json?.message}`);

  const delB = await soloDelete(B, id);
  check("solo DELETE by a participant who did not add it -> 403 EXPENSE_NOT_YOURS", notYours(delB), `${delB.status} ${delB.json?.message}`);
  check("solo DELETE by non-payer participant: expense and splits still stored", expenseExists(id) && splitCount(id) === 2, `exists=${expenseExists(id)} splits=${splitCount(id)}`);
  check("solo DELETE by non-payer participant: no EXPENSE_DELETED activity written", activityCount("EXPENSE_DELETED", desc) === 0, `rows=${activityCount("EXPENSE_DELETED", desc)}`);

  // Each probe gets its own payment, so a reproduced defect above cannot mask the ones below.
  const xDesc = `del outsider ${RUN}`;
  const xExp = await soloPost(A, { amount: 100, description: xDesc, splits: [{ userId: A.id, amount: 50 }, { userId: B.id, amount: 50 }] });
  const delX = await soloDelete(X, xExp.json?.id);
  check("solo DELETE by non-participant -> 403 'Forbidden' (payer rule not revealed)", delX.status === 403 && delX.json?.message === "Forbidden", `${delX.status} ${delX.json?.message}`);
  check("solo DELETE by non-participant: expense still stored, no activity", expenseExists(xExp.json?.id) && activityCount("EXPENSE_DELETED", xDesc) === 0);

  const missing = await soloDelete(A, `missing-${RUN}`);
  check("solo DELETE of an unknown id -> 404", missing.status === 404 && typeof missing.json?.message === "string", `${missing.status}`);

  const payDesc = `del by payer ${RUN}`;
  const payExp = await soloPost(A, { amount: 100, description: payDesc, splits: [{ userId: A.id, amount: 50 }, { userId: B.id, amount: 50 }] });
  const payId = payExp.json?.id;
  const delA = await soloDelete(A, payId);
  check("solo DELETE by payer -> 200", delA.status === 200, `${delA.status} ${delA.text.slice(0, 120)}`);
  check("solo DELETE by payer: expense and splits removed", payExp.status === 201 && !expenseExists(payId) && splitCount(payId) === 0);
  check("solo DELETE by payer: exactly one EXPENSE_DELETED activity", activityCount("EXPENSE_DELETED", payDesc) === 1, `rows=${activityCount("EXPENSE_DELETED", payDesc)}`);

  // Q33: B recorded "A paid for me", so B (not the payer A) is the one who may delete it.
  const recDesc = `del recorded ${RUN}`;
  const recorded = await soloPost(B, { amount: 40, description: recDesc, paidById: A.id, splits: [{ userId: B.id, amount: 40 }] });
  const recDel = await soloDelete(B, recorded.json?.id);
  check("solo DELETE by the non-payer who added it -> 200, row gone", recorded.status === 201 && recDel.status === 200 && !expenseExists(recorded.json?.id), `${recDel.status} ${recDel.json?.message}`);
  const recorded2 = await soloPost(B, { amount: 40, description: `${recDesc} 2`, paidById: A.id, splits: [{ userId: B.id, amount: 40 }] });
  const recDelA = await soloDelete(A, recorded2.json?.id);
  check("solo DELETE of a payment someone else added, by its payer -> 403 EXPENSE_NOT_YOURS, row kept", recorded2.status === 201 && notYours(recDelA) && expenseExists(recorded2.json?.id), `${recDelA.status}`);

  // Guest payer: the guest's owner added it, so only the owner may delete it.
  const guestRes = await call("/api/solo/guests", { method: "POST", bearer: O.token, body: { name: `Guest ${RUN}` } });
  const G = guestRes.json?.guest?.id;
  check("solo guest create -> 201", guestRes.status === 201 && typeof G === "string", `${guestRes.status}`);
  const gDesc = `del guest paid ${RUN}`;
  const guestPaid = await soloPost(O, { amount: 100, description: gDesc, paidById: G, splits: [{ userId: O.id, amount: 50 }, { userId: P.id, amount: 50 }] });
  check("solo POST by owner with guest payer -> 201", guestPaid.status === 201, `${guestPaid.status} ${guestPaid.text.slice(0, 120)}`);
  const gDelP = await soloDelete(P, guestPaid.json?.id);
  check("solo DELETE of guest-paid payment by real participant -> 403 EXPENSE_NOT_YOURS, row kept", notYours(gDelP) && expenseExists(guestPaid.json?.id), `${gDelP.status} ${gDelP.json?.message}`);
  const guestPaid2 = await soloPost(O, { amount: 100, description: `${gDesc} 2`, paidById: G, splits: [{ userId: O.id, amount: 50 }, { userId: P.id, amount: 50 }] });
  const gDelO = await soloDelete(O, guestPaid2.json?.id);
  check("solo DELETE of guest-paid payment by the guest's owner -> 200, row gone", guestPaid2.status === 201 && gDelO.status === 200 && !expenseExists(guestPaid2.json?.id), `${gDelO.status} ${gDelO.text.slice(0, 120)}`);

  // Group expenses follow the same adder rule (Q33).
  const groupId = await createGroup(A, `solo-del-group-${RUN}`);
  await addMembers(A, groupId, [B]);
  const gExp = await call("/api/expenses", { method: "POST", bearer: A.token, body: { amount: 80, description: `group del ${RUN}`, groupId } });
  const gDel = await soloDelete(B, gExp.json?.id);
  check("group expense DELETE by a member who did not add it -> 403 EXPENSE_NOT_YOURS, row kept", gExp.status === 201 && notYours(gDel) && expenseExists(gExp.json?.id), `create=${gExp.status} delete=${gDel.status}`);
  const gDelA = await soloDelete(A, gExp.json?.id);
  check("group expense DELETE by its adder -> 200, row gone", gDelA.status === 200 && !expenseExists(gExp.json?.id), `${gDelA.status}`);
}

async function deleteRace() {
  const A = await makeUser("solo-race-a", { name: `Ravi ${RUN}` });
  const B = await makeUser("solo-race-b", { name: `Rita ${RUN}` });
  const statuses = [];
  let badShape = 0, dupActivities = 0, leftovers = 0;
  for (let i = 0; i < ITERATIONS; i++) {
    const desc = `race del ${RUN} ${i}`;
    const created = await soloPost(A, { amount: 10, description: desc, splits: [{ userId: B.id, amount: 10 }] });
    if (created.status !== 201) { badShape++; continue; }
    const results = await Promise.all([0, 1, 2].map(() => soloDelete(A, created.json.id)));
    const s = results.map((x) => x.status);
    statuses.push(s.join("/"));
    if (s.filter((x) => x === 200).length !== 1 || s.filter((x) => x === 404).length !== 2) badShape++;
    if (activityCount("EXPENSE_DELETED", desc) !== 1) dupActivities++;
    if (expenseExists(created.json.id)) leftovers++;
  }
  const flat = statuses.join("/").split("/");
  check(`parallel solo DELETEs (3x, ${ITERATIONS} iterations) never 500`, !flat.includes("500"), statuses.join(" "));
  check("parallel solo DELETEs -> exactly one 200 and the rest 404", badShape === 0, statuses.join(" "));
  check("parallel solo DELETEs -> exactly one EXPENSE_DELETED activity per expense", dupActivities === 0, `iterations with !=1 row: ${dupActivities}`);
  check("parallel solo DELETEs -> expense is gone afterwards", leftovers === 0, `leftovers=${leftovers}`);
}

async function putDeleteRace() {
  const A = await makeUser("solo-pr-a", { name: `Pia ${RUN}` });
  const B = await makeUser("solo-pr-b", { name: `Pol ${RUN}` });
  const outcomes = [];
  let deleteNot200 = 0, putBad = 0, editedMismatch = 0, leftovers = 0;
  for (let i = 0; i < ITERATIONS; i++) {
    const desc = `race put ${RUN} ${i}`;
    const created = await soloPost(A, { amount: 10, description: desc, splits: [{ userId: B.id, amount: 10 }] });
    if (created.status !== 201) { putBad++; continue; }
    const id = created.json.id;
    const [put, del] = await Promise.all([
      soloPut(A, id, { amount: 20, description: desc, category: "FOOD", splits: [{ userId: B.id, amount: 20 }] }),
      soloDelete(A, id),
    ]);
    outcomes.push(`${put.status}/${del.status}`);
    if (del.status !== 200) deleteNot200++;
    if (put.status !== 200 && put.status !== 404) putBad++;
    // A 404 PUT must roll back fully: no orphan EXPENSE_EDITED row.
    const edited = activityCount("EXPENSE_EDITED", desc);
    if (put.status === 404 && edited !== 0) editedMismatch++;
    if (put.status === 200 && edited !== 1) editedMismatch++;
    if (expenseExists(id) || splitCount(id) !== 0) leftovers++;
  }
  check(`solo PUT racing DELETE (${ITERATIONS} iterations) never 500`, !outcomes.some((o) => o.includes("500")), outcomes.join(" "));
  check("solo PUT racing DELETE -> PUT is 200 or 404 (loser gets 404)", putBad === 0, outcomes.join(" "));
  check("solo PUT racing DELETE -> DELETE is 200", deleteNot200 === 0, outcomes.join(" "));
  check("solo PUT racing DELETE -> no orphan EXPENSE_EDITED for a 404 PUT", editedMismatch === 0, `mismatches=${editedMismatch}`);
  check("solo PUT racing DELETE -> expense and splits gone afterwards", leftovers === 0, `leftovers=${leftovers}`);
}

const latestMetadata = (type, payerId, descriptions) => {
  const raw = sql(`select metadata::text from "Activity" where type = ${q(type)} and "groupId" is null and "userId" = ${q(payerId)} and metadata->>'description' in (${descriptions.map(q).join(", ")}) order by "createdAt" desc limit 1`);
  try { return JSON.parse(raw); } catch { return null; }
};

// Holds a lock on the expense's split rows from a separate session, so the first request blocks
// mid-transaction (after it has locked the expense row) while the second one starts.
async function withSplitsLocked(expenseId, run) {
  const appName = `e2e-splitlock-${RUN}`;
  const holder = spawn("psql", ["-h", "localhost", "-p", PG_PORT, "-U", "postgres", "-d", "splitkaro_test", "-q"], {
    stdio: ["pipe", "ignore", "ignore"],
    env: { ...process.env, PGAPPNAME: appName },
  });
  const exited = new Promise((resolve) => holder.on("exit", resolve));
  holder.stdin.end(`BEGIN; SELECT 1 FROM "ExpenseSplit" WHERE "expenseId" = ${q(expenseId)} FOR UPDATE; SELECT pg_sleep(${HOLD_MS / 1000}); COMMIT;\n`);
  for (let i = 0; i < 40 && sql(`select count(*) from pg_stat_activity where application_name = ${q(appName)} and state = 'active'`) === "0"; i++) {
    await pause(50);
  }
  const result = await run();
  await exited;
  return result;
}

// The expense row is locked before it is read, so the request that commits second builds its
// activity metadata and fan-out from the first one's result, not from a stale snapshot.
async function lockedReadRaces() {
  const A = await makeUser("solo-lk-a", { name: `Lena ${RUN}` });
  const [B, C, D] = await Promise.all(["solo-lk-b", "solo-lk-c", "solo-lk-d"].map((tag) => makeUser(tag)));
  const LOCK_ITERATIONS = 3;

  const pdOutcomes = [];
  let pdStale = 0;
  for (let i = 0; i < LOCK_ITERATIONS; i++) {
    const desc = `lock pd ${RUN} ${i}`;
    const edited = `${desc} edited`;
    const created = await soloPost(A, { amount: 10, description: desc, splits: [{ userId: B.id, amount: 10 }] });
    if (created.status !== 201) { pdOutcomes.push(`setup ${created.status}`); continue; }
    const id = created.json.id;
    const [put, del] = await withSplitsLocked(id, async () => {
      const putting = soloPut(A, id, { amount: 10, description: edited, splits: [{ userId: C.id, amount: 10 }] });
      await pause(SECOND_REQUEST_DELAY_MS);
      return Promise.all([putting, soloDelete(A, id)]);
    });
    pdOutcomes.push(`${put.status}/${del.status}`);
    const meta = latestMetadata("EXPENSE_DELETED", A.id, [desc, edited]);
    if (put.status !== 200 || del.status !== 200 || meta?.description !== edited || !meta?.participantIds?.includes(C.id)) pdStale++;
  }
  check("solo DELETE arriving while a PUT (B->C) holds the row -> both 200, EXPENSE_DELETED has the edited description and C",
    pdStale === 0, `stale=${pdStale}/${LOCK_ITERATIONS} ${pdOutcomes.join(" ")}`);

  const ppOutcomes = [];
  let ppStale = 0;
  for (let i = 0; i < LOCK_ITERATIONS; i++) {
    const desc = `lock pp ${RUN} ${i}`;
    const created = await soloPost(A, { amount: 10, description: desc, splits: [{ userId: B.id, amount: 10 }] });
    if (created.status !== 201) { ppOutcomes.push(`setup ${created.status}`); continue; }
    const id = created.json.id;
    const [toC, toD] = await withSplitsLocked(id, async () => {
      const first = soloPut(A, id, { amount: 10, description: `${desc} c`, splits: [{ userId: C.id, amount: 10 }] });
      await pause(SECOND_REQUEST_DELAY_MS);
      return Promise.all([first, soloPut(A, id, { amount: 10, description: `${desc} d`, splits: [{ userId: D.id, amount: 10 }] })]);
    });
    ppOutcomes.push(`${toC.status}/${toD.status}`);
    const finalUser = sql(`select "userId" from "ExpenseSplit" where "expenseId" = ${q(id)}`);
    const meta = latestMetadata("EXPENSE_EDITED", A.id, [`${desc} d`]);
    // The second PUT replaced C, whom the first PUT had added; C still has to be notified and see the edit.
    if (toC.status !== 200 || toD.status !== 200 || finalUser !== D.id || !meta?.participantIds?.includes(C.id)) ppStale++;
  }
  check("solo PUT (B->D) arriving while a PUT (B->C) holds the row -> both 200, the later EXPENSE_EDITED lists C",
    ppStale === 0, `stale=${ppStale}/${LOCK_ITERATIONS} ${ppOutcomes.join(" ")}`);
}

// A PUT that keeps the payer pre-validates against the stored payer; when a concurrent PUT switched it
// to the caller's own guest, the participants are re-validated inside the transaction (on its client).
async function payerSwitchedWhileLocked() {
  const A = await makeUser("solo-sw-a"), B = await makeUser("solo-sw-b");
  const guestRes = await call("/api/solo/guests", { method: "POST", bearer: A.token, body: { name: `Guest ${RUN}` } });
  const G = guestRes.json?.guest?.id;
  const desc = `switch payer ${RUN}`;
  const created = G ? await soloPost(A, { amount: 10, description: desc, splits: [{ userId: A.id, amount: 5 }, { userId: B.id, amount: 5 }] }) : { status: 0 };
  if (created.status !== 201) {
    check("payer switched under the row lock: setup -> guest 201 and expense 201", false, `${guestRes.status}/${created.status}`);
    return;
  }
  const id = created.json.id;
  const splits = [{ userId: A.id, amount: 5 }, { userId: B.id, amount: 5 }];
  const [toGuest, keep] = await withSplitsLocked(id, async () => {
    const first = soloPut(A, id, { amount: 10, description: `${desc} g`, paidById: G, splits });
    await pause(SECOND_REQUEST_DELAY_MS);
    return Promise.all([first, soloPut(A, id, { amount: 10, description: `${desc} keep`, splits })]);
  });
  const row = sql(`select "paidById" || '|' || description from "Expense" where id = ${q(id)}`);
  const meta = latestMetadata("EXPENSE_EDITED", A.id, [`${desc} keep`]);
  check("solo PUT keeping the payer, after a concurrent PUT switched it to A's guest -> both 200, the guest stays payer",
    toGuest.status === 200 && keep.status === 200 && row === `${G}|${desc} keep` && meta?.paidById === G,
    `${toGuest.status}/${keep.status} row=${row === `${G}|${desc} keep` ? "guest|keep" : row} metaPayer=${meta?.paidById === G ? "guest" : meta?.paidById}`);
}

// Equal splits that don't divide evenly: the leftover paisa goes to the payer, so it never shows up as a debt.
async function payerAbsorbsRemainder() {
  const A = await makeUser("solo-rem-a"), B = await makeUser("solo-rem-b"), C = await makeUser("solo-rem-c");
  const gid = await createGroup(A, `solo-rem-${RUN}`);
  await addMembers(A, gid, [B, C]);
  const shares = (id) => Object.fromEntries(sql(`select "userId" || '=' || amount from "ExpenseSplit" where "expenseId" = ${q(id)}`).split(/\r?\n/).map((row) => row.split("=")));
  const created = await call("/api/expenses", { method: "POST", bearer: A.token, body: { groupId: gid, amount: 100, description: `rem ${RUN}`, paidById: C.id } });
  const s1 = created.status === 201 ? shares(created.json.id) : {};
  check("group POST 100 among 3 with no splits, paid by C -> C holds the extra paisa (33.34), others 33.33",
    created.status === 201 && s1[C.id] === "33.34" && s1[A.id] === "33.33" && s1[B.id] === "33.33", `${created.status} ${JSON.stringify(s1)}`);
  const edited = created.status === 201
    ? await soloPut(A, created.json.id, { amount: 200.02, description: `rem ${RUN}`, paidById: B.id })
    : { status: 0 };
  const s2 = edited.status === 200 ? shares(created.json.id) : {};
  check("group PUT 200.02 among 3 with no splits, paid by B -> B holds the extra paisa (66.68), others 66.67",
    edited.status === 200 && s2[B.id] === "66.68" && s2[A.id] === "66.67" && s2[C.id] === "66.67", `${edited.status} ${JSON.stringify(s2)}`);

  const third = 100 / 3;
  const soloSplits = [A, B, C].map((u) => ({ userId: u.id, amount: third }));
  const solo = await soloPost(A, { amount: 100, description: `rem solo ${RUN}`, paidById: C.id, splits: soloSplits });
  const s3 = solo.status === 201 ? shares(solo.json.id) : {};
  check("solo POST 100 as three unrounded web thirds, paid by C -> C holds the extra paisa (33.34)",
    solo.status === 201 && s3[C.id] === "33.34" && s3[A.id] === "33.33" && s3[B.id] === "33.33", `${solo.status} ${JSON.stringify(s3)}`);
  const soloEdit = solo.status === 201
    ? await soloPut(A, solo.json.id, { amount: 100, description: `rem solo ${RUN}`, paidById: B.id, splits: soloSplits })
    : { status: 0 };
  const s4 = soloEdit.status === 200 ? shares(solo.json.id) : {};
  check("solo PUT by adder A, same thirds, payer now B -> B holds the extra paisa (33.34)",
    soloEdit.status === 200 && s4[B.id] === "33.34" && s4[A.id] === "33.33" && s4[C.id] === "33.33", `${soloEdit.status} ${JSON.stringify(s4)}`);
}

// A 1-paisa individual balance is real money and must be shown so it can be settled.
async function onePaisaSoloBalance(r) {
  const A = await makeUser("solo-1p-a"), B = await makeUser("solo-1p-b");
  const created = await soloPost(A, { amount: 0.01, description: `one paisa ${RUN}`, splits: [{ userId: B.id, amount: 0.01 }] });
  check("solo POST 0.01 paid by A for B -> 201", created.status === 201, `${created.status} ${created.text.slice(0, 120)}`);
  for (const u of [A, B]) {
    await r.del(`group:solo-transactions:${u.id}`);
    await r.del(`groups:${u.id}:active`);
  }
  const debtTo = (rows, other) => (rows ?? []).find((d) => d.userId === other.id)?.amount;
  const dA = await call("/api/groups/solo-transactions", { bearer: A.token });
  const dB = await call("/api/groups/solo-transactions", { bearer: B.token });
  check("solo detail shows the 0.01 balance on both sides (A +0.01, B -0.01)",
    Math.abs((debtTo(dA.json?.debts, B) ?? 0) - 0.01) < 1e-9 && Math.abs((debtTo(dB.json?.debts, A) ?? 0) + 0.01) < 1e-9,
    `A=${JSON.stringify(dA.json?.debts)} B=${JSON.stringify(dB.json?.debts)}`);
  const list = await call("/api/groups", { bearer: B.token });
  const soloEntry = Array.isArray(list.json) ? list.json.find((g) => g.id === "solo-transactions") : undefined;
  check("groups list keeps the Individual Payments entry for a 0.01 balance", Math.abs((debtTo(soloEntry?.debts, A) ?? 0) + 0.01) < 1e-9,
    JSON.stringify(soloEntry?.debts ?? null));
}

// Legacy rows hold unrounded splits. Balances are summed in whole paise, so a 1.005 share shows as
// 1.01 and paying exactly the shown (toFixed(2)) amount clears it on both sides, with no residue.
async function legacyHalfPaisaSoloBalance(r) {
  const A = await makeUser("solo-half-a"), B = await makeUser("solo-half-b");
  const id = randomUUID();
  sql(`insert into "Expense"(id, description, amount, "paidById", "updatedAt") values (${q(id)}, ${q(`legacy half paisa ${RUN}`)}, 2.01, ${q(A.id)}, now())`);
  sql(`insert into "ExpenseSplit"(id, amount, "expenseId", "userId") values (${q(randomUUID())}, 1.005, ${q(id)}, ${q(A.id)})`);
  sql(`insert into "ExpenseSplit"(id, amount, "expenseId", "userId") values (${q(randomUUID())}, 1.005, ${q(id)}, ${q(B.id)})`);
  for (const u of [A, B]) {
    await r.del(`group:solo-transactions:${u.id}`);
    await r.del(`groups:${u.id}:active`);
  }
  const views = async (u, other) => {
    const detail = await call("/api/groups/solo-transactions", { bearer: u.token });
    const list = await call("/api/groups", { bearer: u.token });
    const entry = Array.isArray(list.json) ? list.json.find((g) => g.id === "solo-transactions") : undefined;
    const pick = (rows) => (rows ?? []).find((d) => d.userId === other.id)?.amount;
    return { detail: pick(detail.json?.debts), list: pick(entry?.debts), balance: entry?.yourBalance, statuses: `${detail.status}/${list.status}` };
  };
  const a0 = await views(A, B), b0 = await views(B, A);
  check("legacy solo split of 1.005: detail and list show exactly 1.01 on both sides (A +1.01, B -1.01)",
    a0.detail === 1.01 && a0.list === 1.01 && a0.balance === 1.01 && b0.detail === -1.01 && b0.list === -1.01 && b0.balance === -1.01,
    `A=${JSON.stringify(a0)} B=${JSON.stringify(b0)}`);

  const prefill = Math.abs(b0.detail ?? 0).toFixed(2);
  const paid = await call("/api/settlements", { method: "POST", bearer: B.token, body: { amount: Number(prefill), groupId: null, payerId: B.id, receiverId: A.id } });
  const a1 = await views(A, B), b1 = await views(B, A);
  check(`legacy 1.005 split: paying the shown amount (${prefill}) clears it in both users' detail and list views`,
    paid.status === 201 && [a1, b1].every((v) => v.detail === undefined && v.list === undefined && v.balance === undefined),
    `pay=${paid.status} A=${JSON.stringify(a1)} B=${JSON.stringify(b1)}`);
}

// Values saved before the Phase 4 caps: resending them unchanged must not block an edit to another field.
async function legacyValuesOnEdit() {
  const A = await makeUser("solo-lg-a", { name: `Lal ${RUN}` });
  const B = await makeUser("solo-lg-b", { name: `Lop ${RUN}` });
  const longDesc = `Legacy ${RUN} ${"x".repeat(230)}`;
  const stored = (id) => sql(`select amount || '|' || description || '|' || to_char("transactionDate", 'YYYY-MM-DD HH24:MI:SS') from "Expense" where id = ${q(id)}`);
  const makeLegacy = (id) => sql(`update "Expense" set description = ${q(longDesc)}, "transactionDate" = '1999-05-01 12:00:00' where id = ${q(id)}`);

  const solo = await soloPost(A, { amount: 10, description: `legacy solo ${RUN}`, splits: [{ userId: B.id, amount: 10 }] });
  check("legacy setup: solo POST -> 201", solo.status === 201, `${solo.status}`);
  const sid = solo.json?.id;
  makeLegacy(sid);
  let res = await soloPut(A, sid, { amount: 20, description: longDesc, transactionDate: "1999-05-01", splits: [{ userId: B.id, amount: 20 }] });
  check("legacy solo PUT resending the stored 250-char description and pre-2000 date (date-only) -> 200, both kept",
    res.status === 200 && stored(sid) === `20|${longDesc}|1999-05-01 12:00:00`, `${res.status} ${res.json?.message ?? ""} ${stored(sid)}`);
  res = await soloPut(A, sid, { amount: 21, description: longDesc, transactionDate: "1999-05-01T12:00:00.000Z", splits: [{ userId: B.id, amount: 21 }] });
  check("legacy solo PUT resending the stored date as a full timestamp -> 200, kept",
    res.status === 200 && stored(sid) === `21|${longDesc}|1999-05-01 12:00:00`, `${res.status} ${res.json?.message ?? ""} ${stored(sid)}`);
  res = await soloPut(A, sid, { amount: 22, description: `${longDesc}y`, splits: [{ userId: B.id, amount: 22 }] });
  check("legacy solo PUT with a changed over-long description -> 400 cap message",
    res.status === 400 && res.json?.message === "Description must be 200 characters or fewer" && stored(sid).startsWith("21|"), `${res.status} ${res.json?.message}`);
  res = await soloPut(A, sid, { amount: 22, description: longDesc, transactionDate: "1998-01-01", splits: [{ userId: B.id, amount: 22 }] });
  check("legacy solo PUT with a new pre-2000 date -> 400 range message",
    res.status === 400 && /^Transaction date must be between/.test(res.json?.message ?? "") && stored(sid).startsWith("21|"), `${res.status} ${res.json?.message}`);
  res = await soloPut(A, sid, { amount: 23, description: "fresh text", transactionDate: "2024-03-10", splits: [{ userId: B.id, amount: 23 }] });
  check("legacy solo PUT with new valid values -> 200 and both replaced",
    res.status === 200 && stored(sid) === "23|fresh text|2024-03-10 00:00:00", `${res.status} ${stored(sid)}`);

  const gid = await createGroup(A, `solo-lg-${RUN}`);
  await addMembers(A, gid, [B]);
  const grp = await call("/api/expenses", { method: "POST", bearer: A.token, body: { groupId: gid, amount: 30, description: `legacy grp ${RUN}` } });
  check("legacy setup: group expense POST -> 201", grp.status === 201, `${grp.status}`);
  const eid = grp.json?.id;
  makeLegacy(eid);
  res = await soloPut(A, eid, { amount: 40, description: longDesc, transactionDate: "1999-05-01" });
  check("legacy group expense PUT resending the stored description and date -> 200, both kept",
    res.status === 200 && stored(eid) === `40|${longDesc}|1999-05-01 12:00:00`, `${res.status} ${res.json?.message ?? ""} ${stored(eid)}`);
  res = await soloPut(A, eid, { amount: 41, description: `${longDesc}y` });
  check("legacy group expense PUT with a changed over-long description -> 400",
    res.status === 400 && res.json?.message === "Description must be 200 characters or fewer", `${res.status} ${res.json?.message}`);

  const groupPut = (body) => call(`/api/groups/${gid}`, { method: "PUT", bearer: A.token, body });
  const groupRow = () => sql(`select name || '|' || "simplifyDebts" from "Group" where id = ${q(gid)}`);
  const renames = () => Number(sql(`select count(*) from "Activity" where "groupId" = ${q(gid)} and type = 'GROUP_RENAMED'`));
  const spaced = `Goa  Trip ${RUN}`;
  sql(`update "Group" set name = ${q(spaced)}, "simplifyDebts" = false where id = ${q(gid)}`);
  res = await groupPut({ name: spaced, simplifyDebts: true });
  check("legacy group PUT toggle resending a double-space name -> 200, name untouched, no GROUP_RENAMED",
    res.status === 200 && groupRow() === `${spaced}|true` && renames() === 0, `${res.status} ${groupRow()} renames=${renames()}`);
  const longName = `Long ${RUN} ${"n".repeat(110)}`;
  sql(`update "Group" set name = ${q(longName)} where id = ${q(gid)}`);
  res = await groupPut({ name: longName, simplifyDebts: false });
  check("legacy group PUT toggle resending a 120-char name -> 200, name untouched, toggle applied",
    res.status === 200 && groupRow() === `${longName}|false` && renames() === 0, `${res.status} ${res.json?.message ?? ""} ${groupRow()}`);
  res = await groupPut({ name: `${longName}z` });
  check("legacy group PUT with a changed over-long name -> 400 cap message",
    res.status === 400 && res.json?.message === "Group name must be 100 characters or fewer", `${res.status} ${res.json?.message}`);
  res = await groupPut({ name: `Goa  Trip  ${RUN} new` });
  check("group PUT with a genuinely new name still collapses whitespace and logs one GROUP_RENAMED",
    res.status === 200 && groupRow() === `Goa Trip ${RUN} new|false` && renames() === 1, `${res.status} ${groupRow()} renames=${renames()}`);
}

async function activityFeed(r) {
  const C = await makeUser("solo-act-c", { name: `Carol ${RUN}` });
  const D = await makeUser("solo-act-d", { name: `Dan ${RUN}` });
  const H = await makeUser("solo-act-h", { name: `Hari ${RUN}` });
  const O = await makeUser("solo-act-owner", { name: `Ojas ${RUN}` });
  const P = await makeUser("solo-act-p", { name: `Pooja ${RUN}` });
  const E = await makeUser("solo-act-e", { name: `Esha ${RUN}` });
  const F = await makeUser("solo-act-f", { name: `Faiz ${RUN}` });
  const everyone = [C, D, H, O, P, E, F];

  const unauth = await call("/api/activities");
  check("GET /api/activities without auth -> 401", unauth.status === 401, `${unauth.status}`);

  const addedDesc = `act added ${RUN}`;
  const added = await soloPost(C, { amount: 40, description: addedDesc, splits: [{ userId: C.id, amount: 20 }, { userId: D.id, amount: 20 }] });
  check("solo POST C pays 40 with D -> 201", added.status === 201, `${added.status}`);
  check("solo POST: stored EXPENSE_ADDED metadata.participantIds = {C, D}", sameSet(storedParticipantIds("EXPENSE_ADDED", addedDesc), [C.id, D.id]), JSON.stringify(storedParticipantIds("EXPENSE_ADDED", addedDesc)));

  const settle = await call("/api/settlements", { method: "POST", bearer: C.token, body: { amount: 15, groupId: null, payerId: C.id, receiverId: D.id } });
  check("solo settlement C -> D -> 2xx", settle.status === 201 || settle.status === 200, `${settle.status} ${settle.text.slice(0, 120)}`);
  const settleRowId = sql(`select id from "Activity" where type = 'SETTLEMENT_ADDED' and "groupId" is null and "userId" = ${q(C.id)} order by "createdAt" desc limit 1`);

  const editDesc = `act edited ${RUN}`;
  const toEdit = await soloPost(C, { amount: 60, description: editDesc, splits: [{ userId: C.id, amount: 30 }, { userId: D.id, amount: 30 }] });
  const edit = await soloPut(C, toEdit.json?.id, { amount: 80, description: editDesc, splits: [{ userId: C.id, amount: 40 }, { userId: D.id, amount: 40 }] });
  check("solo PUT by payer C (amount 60 -> 80) -> 200, stored amount 80", edit.status === 200 && sql(`select amount from "Expense" where id = ${q(toEdit.json?.id ?? "")}`) === "80", `${edit.status}`);

  const delDesc = `act deleted ${RUN}`;
  const toDel = await soloPost(C, { amount: 10, description: delDesc, splits: [{ userId: D.id, amount: 10 }] });
  const del = await soloDelete(C, toDel.json?.id);
  check("solo DELETE by payer C -> 200", del.status === 200, `${del.status}`);

  const moveDesc = `act moved ${RUN}`;
  const toMove = await soloPost(C, { amount: 50, description: moveDesc, splits: [{ userId: C.id, amount: 25 }, { userId: D.id, amount: 25 }] });
  const move = await soloPut(C, toMove.json?.id, { amount: 50, description: moveDesc, splits: [{ userId: C.id, amount: 25 }, { userId: H.id, amount: 25 }] });
  check("solo PUT replacing D with H -> 200", move.status === 200, `${move.status}`);

  check("solo PUT: stored EXPENSE_EDITED metadata.participantIds = {C, D}", sameSet(storedParticipantIds("EXPENSE_EDITED", editDesc), [C.id, D.id]), JSON.stringify(storedParticipantIds("EXPENSE_EDITED", editDesc)));
  check("solo DELETE: stored EXPENSE_DELETED metadata.participantIds = {C, D}", sameSet(storedParticipantIds("EXPENSE_DELETED", delDesc), [C.id, D.id]), JSON.stringify(storedParticipantIds("EXPENSE_DELETED", delDesc)));
  check("solo PUT removing D: stored EXPENSE_EDITED participantIds = old ∪ new = {C, D, H}", sameSet(storedParticipantIds("EXPENSE_EDITED", moveDesc), [C.id, D.id, H.id]), JSON.stringify(storedParticipantIds("EXPENSE_EDITED", moveDesc)));

  // Guest owner acts; the real participant is not the payer and must see an anonymised actor.
  const guestRes = await call("/api/solo/guests", { method: "POST", bearer: O.token, body: { name: `Guesty ${RUN}` } });
  const G = guestRes.json?.guest?.id;
  const gDesc = `act guest ${RUN}`;
  const gDelDesc = `act guest gone ${RUN}`;
  const gExp = await soloPost(O, { amount: 100, description: gDesc, paidById: G, splits: [{ userId: O.id, amount: 50 }, { userId: P.id, amount: 50 }] });
  const gEdit = await soloPut(O, gExp.json?.id, { amount: 120, description: gDesc, paidById: G, splits: [{ userId: O.id, amount: 60 }, { userId: P.id, amount: 60 }] });
  const gExp2 = await soloPost(O, { amount: 30, description: gDelDesc, paidById: G, splits: [{ userId: O.id, amount: 15 }, { userId: P.id, amount: 15 }] });
  const gDel = await soloDelete(O, gExp2.json?.id);
  check("guest-paid payment: owner create/edit/delete -> 201/200/201/200",
    gExp.status === 201 && gEdit.status === 200 && gExp2.status === 201 && gDel.status === 200,
    `${gExp.status}/${gEdit.status}/${gExp2.status}/${gDel.status}`);

  // q12-edited-deleted-no-participant-metadata: read before any flood.
  const dFeed = await feed(r, D);
  check("participant D GET /api/activities -> 200", dFeed.status === 200, `${dFeed.status}`);
  const dEdited = findRow(dFeed.rows, "EXPENSE_EDITED", editDesc);
  const dDeleted = findRow(dFeed.rows, "EXPENSE_DELETED", delDesc);
  const dMoved = findRow(dFeed.rows, "EXPENSE_EDITED", moveDesc);
  check("non-payer participant D sees EXPENSE_EDITED for a payment they are in", Boolean(dEdited), dFeed.rows.map((a) => a.type).join(","));
  check("non-payer participant D sees EXPENSE_DELETED for a payment they were in", Boolean(dDeleted));
  check("participant D removed by an edit still sees that EXPENSE_EDITED row", Boolean(dMoved));
  for (const [label, row] of [["EDITED", dEdited], ["DELETED", dDeleted], ["EDITED (removed)", dMoved]]) {
    if (!row) continue;
    check(`D's ${label} row: response metadata has no participantIds`, !("participantIds" in (row.metadata ?? {})), JSON.stringify(row.metadata));
    check(`D's ${label} row: response contains no emails`, !leaksEmail(row, everyone));
  }
  if (dEdited) {
    const ids = dEdited.metadata?.splitUserIds;
    check("D's EDITED row: splitUserIds (if present) trimmed to [D]", ids === undefined || (Array.isArray(ids) && ids.length === 1 && ids[0] === D.id), JSON.stringify(ids));
  }
  if (dMoved) {
    const ids = dMoved.metadata?.splitUserIds;
    check("removed participant D's EDITED row: splitUserIds (if present) trimmed to []", ids === undefined || (Array.isArray(ids) && ids.length === 0), JSON.stringify(ids));
  }
  check("no row in D's feed carries participantIds or another user's email",
    dFeed.rows.every((a) => !("participantIds" in (a.metadata ?? {})) && !leaksEmail(a, everyone)));

  const hFeed = await feed(r, H);
  const hMoved = findRow(hFeed.rows, "EXPENSE_EDITED", moveDesc);
  check("newly added participant H sees the EXPENSE_EDITED row, splitUserIds trimmed to [H]",
    Boolean(hMoved) && (hMoved.metadata?.splitUserIds === undefined || JSON.stringify(hMoved.metadata.splitUserIds) === JSON.stringify([H.id])),
    JSON.stringify(hMoved?.metadata ?? null));

  const cFeed = await feed(r, C);
  check("payer C's feed rows carry no participantIds", cFeed.status === 200 && cFeed.rows.every((a) => !("participantIds" in (a.metadata ?? {}))));
  const cEdited = findRow(cFeed.rows, "EXPENSE_EDITED", editDesc);
  check("payer C still sees full splitUserIds on their EDITED row (privacy trim is for non-payers)",
    Boolean(cEdited) && (cEdited.metadata?.splitUserIds === undefined || sameSet(cEdited.metadata.splitUserIds, [C.id, D.id])),
    JSON.stringify(cEdited?.metadata ?? null));

  const pFeed = await feed(r, P);
  const pEdited = findRow(pFeed.rows, "EXPENSE_EDITED", gDesc);
  const pDeleted = findRow(pFeed.rows, "EXPENSE_DELETED", gDelDesc);
  const pAdded = findRow(pFeed.rows, "EXPENSE_ADDED", gDesc);
  check("guest-paid: non-payer P's EXPENSE_ADDED row still anonymised (Phase 3)", Boolean(pAdded) && pAdded.message === `Someone added "${gDesc}"` && pAdded.userId === null, pAdded?.message);
  check(`guest-paid: non-payer P sees owner's edit as 'Someone updated "<desc>"'`, pEdited?.message === `Someone updated "${gDesc}"`, pEdited?.message ?? "row missing");
  check(`guest-paid: non-payer P sees owner's delete as 'Someone deleted "<desc>"'`, pDeleted?.message === `Someone deleted "${gDelDesc}"`, pDeleted?.message ?? "row missing");
  check("guest-paid: P's EDITED/DELETED rows hide the owner's identity and carry no participantIds",
    [pEdited, pDeleted].every((row) => !row || (row.userId === null && !JSON.stringify(row).includes(O.id) && !("participantIds" in (row.metadata ?? {})))));

  // q12-activities-platform-window: 60 unrelated solo payments by other fresh users.
  let floodOk = 0;
  for (let batch = 0; batch < 6; batch++) {
    const res = await Promise.all(Array.from({ length: 10 }, (_, k) =>
      soloPost(E, { amount: 1, description: `act flood ${RUN} ${batch * 10 + k}`, splits: [{ userId: F.id, amount: 1 }] })));
    floodOk += res.filter((x) => x.status === 201).length;
  }
  check("flood: 60 unrelated solo payments by E/F -> all 201", floodOk === 60, `ok=${floodOk}`);

  const cAfter = await feed(r, C);
  const dAfter = await feed(r, D);
  check("after 60 newer unrelated solo rows: actor C's feed still has their EXPENSE_ADDED", Boolean(findRow(cAfter.rows, "EXPENSE_ADDED", addedDesc)), `status=${cAfter.status} rows=${cAfter.rows.length}`);
  check("after 60 newer unrelated solo rows: actor C's feed still has their EXPENSE_EDITED", Boolean(findRow(cAfter.rows, "EXPENSE_EDITED", editDesc)));
  check("after 60 newer unrelated solo rows: participant D's feed still has C's EXPENSE_ADDED", Boolean(findRow(dAfter.rows, "EXPENSE_ADDED", addedDesc)), `status=${dAfter.status} rows=${dAfter.rows.length}`);
  check("after 60 newer unrelated solo rows: participant D's feed still has the EDITED and DELETED rows",
    Boolean(findRow(dAfter.rows, "EXPENSE_EDITED", editDesc)) && Boolean(findRow(dAfter.rows, "EXPENSE_DELETED", delDesc)));
  check("after 60 newer unrelated solo rows: receiver D's feed still has the solo settlement", dAfter.rows.some((a) => a.id === settleRowId));
  check("C's and D's feeds contain none of E/F's flood rows and at most 30 rows",
    [cAfter, dAfter].every((f) => f.rows.length <= 30 && !f.rows.some((a) => String(a.metadata?.description ?? "").startsWith(`act flood ${RUN}`))));
  const fAfter = await feed(r, F);
  check("flood participant F's feed is capped at 30 rows, newest first",
    fAfter.status === 200 && fAfter.rows.length === 30 && fAfter.rows.every((a, i, all) => i === 0 || new Date(all[i - 1].createdAt) >= new Date(a.createdAt)),
    `rows=${fAfter.rows.length}`);
}

async function legacyOrphanGuestPayer() {
  // Documents current behaviour only: a guest payer whose placeholderOwnerId is NULL (pre-migration rows).
  const O = await makeUser("solo-orphan-owner", { name: `Orla ${RUN}` });
  const P = await makeUser("solo-orphan-p", { name: `Pavan ${RUN}` });
  const guestRes = await call("/api/solo/guests", { method: "POST", bearer: O.token, body: { name: `Orphan ${RUN}` } });
  const G = guestRes.json?.guest?.id;
  const desc = `orphan guest paid ${RUN}`;
  const created = await soloPost(O, { amount: 100, description: desc, paidById: G, splits: [{ userId: O.id, amount: 50 }, { userId: P.id, amount: 50 }] });
  if (created.status !== 201 || !G) {
    check("legacy orphan guest payer: setup -> 201", false, `${guestRes.status}/${created.status}`);
    return;
  }
  sql(`update "User" set "placeholderOwnerId" = null where id = ${q(G)}`);
  const id = created.json.id;
  const results = {
    oDetail: (await call("/api/groups/solo-transactions", { bearer: O.token })).status,
    pDetail: (await call("/api/groups/solo-transactions", { bearer: P.token })).status,
    oFriends: (await call("/api/friends", { bearer: O.token })).status,
    pActivities: (await call("/api/activities", { bearer: P.token })).status,
    oPut: (await soloPut(O, id, { amount: 100, description: desc, paidById: G, splits: [{ userId: O.id, amount: 50 }, { userId: P.id, amount: 50 }] })).status,
    pDelete: (await soloDelete(P, id)).status,
    oDelete: (await soloDelete(O, id)).status,
  };
  const summaryText = Object.entries(results).map(([k, v]) => `${k}=${v}`).join(" ");
  check("legacy orphan guest payer (owner NULL): solo detail/friends/activities/PUT/DELETE never 500", !Object.values(results).includes(500), summaryText);
  console.log(`INFO  legacy orphan guest payer current behaviour: ${summaryText}; expense still stored=${expenseExists(id)}`);
}

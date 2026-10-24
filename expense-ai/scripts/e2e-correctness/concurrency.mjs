// Phase 4 concurrency + idempotency checks (Redis up). Fresh users/groups per run, tagged with RUN.
// Races run 6-8 iterations through Promise.all and assert invariants, never exact interleavings.
import { spawn } from "node:child_process";
import { makeUser, createGroup, addMembers, call, sql, q, check, RUN } from "../e2e-security/lib.mjs";

const N = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tally = (arr) => arr.reduce((m, s) => ((m[s] = (m[s] ?? 0) + 1), m), {});
const num = (query) => Number(sql(query));
const no500 = (statuses) => !statuses.includes(500);
const pair = (rs) => rs.map((r) => r.status).sort((x, y) => x - y).join(",");

const canon = (v) => {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return v;
};
const sameJson = (x, y) => JSON.stringify(canon(x)) === JSON.stringify(canon(y));

let pool = [];
let userSeq = 0;
const freshUser = (prefix) => makeUser(`cc${prefix}${++userSeq}`);

const realAdmins = (g) => num(`select count(*) from "GroupMember" m join "User" u on u.id=m."userId" where m."groupId"=${q(g)} and m.role='ADMIN' and not u."isPlaceholder"`);
const realMembers = (g) => num(`select count(*) from "GroupMember" m join "User" u on u.id=m."userId" where m."groupId"=${q(g)} and not u."isPlaceholder"`);
const isMember = (g, u) => num(`select count(*) from "GroupMember" where "groupId"=${q(g)} and "userId"=${q(u.id)}`) === 1;
const groupExists = (g) => num(`select count(*) from "Group" where id=${q(g)}`) === 1;
const splitsOfUserInGroup = (g, u) => num(`select count(*) from "ExpenseSplit" s join "Expense" e on e.id=s."expenseId" where e."groupId"=${q(g)} and s."userId"=${q(u.id)}`);

// A fresh owner (so the per-adder add-member limit never trips) plus `size - 1` pooled members.
async function team(tag, size, { promote = [] } = {}) {
  const a = await freshUser(tag);
  const others = pool.slice(0, size - 1);
  const g = await createGroup(a, `cc-${tag}-${RUN}`);
  if (others.length) {
    const r = await addMembers(a, g, others);
    if (r.status !== 201) throw new Error(`team ${tag}: add members ${r.status} ${r.text.slice(0, 120)}`);
  }
  const [b, c] = others;
  for (const idx of promote) {
    const u = others[idx - 1];
    const r = await call(`/api/groups/${g}/members/${u.id}`, { method: "PATCH", bearer: a.token, body: { role: "ADMIN" } });
    if (r.status !== 200) throw new Error(`team ${tag}: promote ${r.status}`);
  }
  return { a, b, c, g };
}

const del = (user, path) => call(path, { method: "DELETE", bearer: user.token });
const post = (user, path, body, key) =>
  call(path, { method: "POST", bearer: user.token, body, headers: key === undefined ? {} : { "Idempotency-Key": key } });
const leave = (user, g) => call(`/api/groups/${g}/leave`, { method: "POST", bearer: user.token });
const patchRole = (user, g, target, role) =>
  call(`/api/groups/${g}/members/${target.id}`, { method: "PATCH", bearer: user.token, body: { role } });
const removeMember = (user, g, target) => del(user, `/api/groups/${g}/members/${target.id}`);

async function section(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(`${name}: section ran without crashing`, false, String(error?.stack ?? error).slice(0, 400));
  }
}

// ---------------------------------------------------------------------------------------------
async function regressions() {
  const { a, b, c, g } = await team("reg", 3);
  const splitsOf = (id) => sql(`select "userId" || ':' || amount from "ExpenseSplit" where "expenseId"=${q(id)} order by "userId"`).split(/\r?\n/).filter(Boolean).sort().join(",");
  const expect = (pairs) => pairs.map(([u, amt]) => `${u.id}:${amt}`).sort().join(",");

  const d1 = `cc-reg-exp-${RUN}`;
  const r1 = await post(a, "/api/expenses", { amount: 100, description: d1, groupId: g, splits: [{ userId: a.id, amount: 60 }, { userId: b.id, amount: 40 }] });
  const row1 = sql(`select amount || '|' || "paidById" || '|' || "groupId" from "Expense" where description=${q(d1)}`);
  check("regression: valid group expense POST -> 201, stored amount 100 paid by requester with splits 60/40",
    r1.status === 201 && row1 === `100|${a.id}|${g}` && splitsOf(r1.json?.id) === expect([[a, 60], [b, 40]]), `${r1.status} ${row1}`);

  const d2 = `cc-reg-eq-${RUN}`;
  const third = 100 / 3;
  const r2 = await post(a, "/api/expenses", { amount: 100, description: d2, groupId: g, splits: [a, b, c].map((u) => ({ userId: u.id, amount: third })) });
  const sum2 = Number(sql(`select coalesce(sum(s.amount),0) from "ExpenseSplit" s join "Expense" e on e.id=s."expenseId" where e.description=${q(d2)}`));
  const cnt2 = num(`select count(*) from "ExpenseSplit" s join "Expense" e on e.id=s."expenseId" where e.description=${q(d2)}`);
  check("regression: web's unrounded equal splits (100/3 each) accepted -> 201, 3 splits summing to 100",
    r2.status === 201 && cnt2 === 3 && Math.abs(sum2 - 100) < 0.01, `${r2.status} sum=${sum2} n=${cnt2} ${r2.text.slice(0, 120)}`);

  const d3 = `cc-reg-fallback-${RUN}`;
  const r3 = await post(b, "/api/expenses", { amount: 90, description: d3, groupId: g });
  check("regression: group expense without splits -> 201, equal split 30/30/30 among current members",
    r3.status === 201 && splitsOf(r3.json?.id) === expect([[a, 30], [b, 30], [c, 30]]), `${r3.status} ${splitsOf(r3.json?.id)}`);

  const r4b = await call(`/api/expenses/${r1.json?.id}`, { method: "PUT", bearer: b.token, body: { amount: 120, description: `${d1}-b`, category: "FOOD" } });
  check("regression: a member who did not add the expense edits it -> 403 EXPENSE_NOT_YOURS, row unchanged",
    r4b.status === 403 && r4b.json?.code === "EXPENSE_NOT_YOURS" && sql(`select amount || '|' || description from "Expense" where id=${q(r1.json?.id)}`) === `100|${d1}`, `${r4b.status} ${r4b.text.slice(0, 120)}`);
  const r4 = await call(`/api/expenses/${r1.json?.id}`, { method: "PUT", bearer: a.token, body: { amount: 120, description: `${d1}-ed`, category: "FOOD", splits: [{ userId: a.id, amount: 60 }, { userId: b.id, amount: 60 }] } });
  const row4 = sql(`select amount || '|' || description from "Expense" where id=${q(r1.json?.id)}`);
  check("regression: the adder edits a group expense among current members -> 200, stored amount/description/splits updated",
    r4.status === 200 && row4 === `120|${d1}-ed` && splitsOf(r1.json?.id) === expect([[a, 60], [b, 60]]), `${r4.status} ${row4}`);

  const r5 = await post(b, "/api/settlements", { amount: 25, groupId: g, payerId: b.id, receiverId: a.id });
  const row5 = sql(`select count(*) || '|' || coalesce(max(amount),0) from "Settlement" where "groupId"=${q(g)} and "payerId"=${q(b.id)} and "receiverId"=${q(a.id)}`);
  check("regression: valid settle POST /api/settlements -> 201, one stored row amount 25 b->a", r5.status === 201 && row5 === "1|25", `${r5.status} ${row5}`);

  const d6 = `cc-reg-legacy-${RUN}`;
  const r6 = await post(c, `/api/groups/${g}/expenses`, { amount: 50, description: d6 });
  const row6 = sql(`select count(*) || '|' || coalesce(max("groupId"),'') from "Expense" where description=${q(d6)}`);
  check("regression: legacy POST /api/groups/:id/expenses valid -> 201, one row in that group", r6.status === 201 && row6 === `1|${g}`, `${r6.status} ${row6}`);

  const r7 = await post(c, `/api/groups/${g}/settlements`, { amount: 7, payerId: c.id, receiverId: a.id });
  const row7 = num(`select count(*) from "Settlement" where "groupId"=${q(g)} and "payerId"=${q(c.id)} and amount=7`);
  check("regression: legacy POST /api/groups/:id/settlements valid -> 201, one row", r7.status === 201 && row7 === 1, `${r7.status} ${row7}`);

  const r8x = await del(c, `/api/expenses/${r3.json?.id}`);
  check("regression: a member who did not add the expense deletes it -> 403 EXPENSE_NOT_YOURS, row kept",
    r8x.status === 403 && r8x.json?.code === "EXPENSE_NOT_YOURS" && num(`select count(*) from "Expense" where id=${q(r3.json?.id)}`) === 1, `${r8x.status}`);
  const r8 = await del(b, `/api/expenses/${r3.json?.id}`);
  const acts8 = num(`select count(*) from "Activity" where type='EXPENSE_DELETED' and "groupId"=${q(g)} and metadata->>'description'=${q(d3)}`);
  check("regression: the adder deletes a group expense -> 200, row gone, one EXPENSE_DELETED activity",
    r8.status === 200 && num(`select count(*) from "Expense" where id=${q(r3.json?.id)}`) === 0 && acts8 === 1, `${r8.status} acts=${acts8}`);
  const r8b = await del(b, `/api/expenses/${r3.json?.id}`);
  check("regression: deleting the same expense again -> 404", r8b.status === 404, `${r8b.status}`);
  const r8c = await call(`/api/expenses/${r3.json?.id}`, { method: "PUT", bearer: b.token, body: { amount: 40, description: "x" } });
  check("regression: PUT on a deleted expense -> 404", r8c.status === 404, `${r8c.status}`);

  const r9 = await patchRole(a, g, c, "ADMIN");
  check("regression: admin promotes member -> 200, role ADMIN stored",
    r9.status === 200 && sql(`select role from "GroupMember" where "groupId"=${q(g)} and "userId"=${q(c.id)}`) === "ADMIN", `${r9.status}`);
  const r9b = await patchRole(a, g, c, "MEMBER");
  check("regression: admin demotes member back -> 200, role MEMBER stored",
    r9b.status === 200 && sql(`select role from "GroupMember" where "groupId"=${q(g)} and "userId"=${q(c.id)}`) === "MEMBER", `${r9b.status}`);

  const t2 = await team("reg2", 3);
  const r10 = await leave(t2.c, t2.g);
  check("regression: settled member leaves -> 200, membership gone", r10.status === 200 && !isMember(t2.g, t2.c), `${r10.status}`);
  const r11 = await removeMember(t2.a, t2.g, t2.b);
  check("regression: admin removes a settled member -> 200, membership gone", r11.status === 200 && !isMember(t2.g, t2.b), `${r11.status}`);
  const r12 = await leave(t2.c, t2.g);
  check("regression: leaving again after leaving -> 404", r12.status === 404, `${r12.status}`);
}

// ---------------------------------------------------------------------------------------------
async function q93Races() {
  const F = "q9-3-membership-races";
  {
    const st = []; let zeroAdmins = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, g } = await team("q93a", 3, { promote: [1] });
      const rs = await Promise.all([leave(a, g), leave(b, g)]);
      st.push(...rs.map((r) => r.status));
      if (realAdmins(g) < 1) zeroAdmins++;
    }
    check(`${F}: two admins of a 3-member group leave at once -> never 500`, no500(st), JSON.stringify(tally(st)));
    check(`${F}: two admins of a 3-member group leave at once -> >= 1 real admin remains (${N}/${N})`, zeroAdmins === 0, `zeroAdmins=${zeroAdmins}/${N}`);
  }
  {
    const st = []; let zeroMembers = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, g } = await team("q93b", 2, { promote: [1] });
      const rs = await Promise.all([leave(a, g), leave(b, g)]);
      st.push(...rs.map((r) => r.status));
      if (realMembers(g) < 1 && groupExists(g)) zeroMembers++;
    }
    check(`${F}: last two real members (both admins) leave at once -> never 500`, no500(st), JSON.stringify(tally(st)));
    check(`${F}: last two real members leave at once -> last-member guard holds, group never left with 0 real members (${N}/${N})`, zeroMembers === 0, `orphaned=${zeroMembers}/${N} ${JSON.stringify(tally(st))}`);
  }
  {
    const st = []; let zeroAdmins = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, g } = await team("q93c", 2, { promote: [1] });
      const rs = await Promise.all([patchRole(a, g, b, "MEMBER"), patchRole(b, g, a, "MEMBER")]);
      st.push(...rs.map((r) => r.status));
      if (realAdmins(g) < 1) zeroAdmins++;
    }
    check(`${F}: two admins demote each other at once -> never 500`, no500(st), JSON.stringify(tally(st)));
    check(`${F}: two admins demote each other at once -> >= 1 real admin remains (${N}/${N})`, zeroAdmins === 0, `zeroAdmins=${zeroAdmins}/${N} ${JSON.stringify(tally(st))}`);
  }
  {
    const st = []; let bad = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, g } = await team("q93d", 3, { promote: [1] });
      const rs = await Promise.all([removeMember(a, g, b), removeMember(b, g, a)]);
      st.push(...rs.map((r) => r.status));
      if (realAdmins(g) < 1) bad++;
    }
    check(`${F}: two admins remove each other at once -> never 500`, no500(st), JSON.stringify(tally(st)));
    check(`${F}: two admins remove each other at once -> >= 1 real admin remains (${N}/${N})`, bad === 0, `zeroAdmins=${bad}/${N} ${JSON.stringify(tally(st))}`);
  }
  {
    const pairs = []; let acts = 0, still = 0;
    for (let i = 0; i < N; i++) {
      const { b, g } = await team("q93e", 2);
      const rs = await Promise.all([leave(b, g), leave(b, g)]);
      pairs.push(pair(rs));
      if (num(`select count(*) from "Activity" where type='MEMBER_LEFT' and "groupId"=${q(g)}`) !== 1) acts++;
      if (isMember(g, b)) still++;
    }
    check(`${F}: double-click leave -> one 200 and one 404, never 500 (${N}/${N})`, pairs.every((p) => p === "200,404"), JSON.stringify(tally(pairs)));
    check(`${F}: double-click leave -> member gone and exactly one MEMBER_LEFT activity`, acts === 0 && still === 0, `badActs=${acts} stillMember=${still}`);
  }
  {
    const st = []; let leaked = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, g } = await team("q93f", 2);
      const rs = await Promise.all([
        leave(b, g),
        post(a, "/api/expenses", { groupId: g, amount: 100, description: `cc-q93f-${RUN}`, splits: [{ userId: b.id, amount: 100 }] }),
      ]);
      st.push(...rs.map((r) => r.status));
      if (!isMember(g, b) && splitsOfUserInGroup(g, b) > 0) leaked++;
    }
    check(`${F}: leave racing an expense that gives the leaver a split -> never 500`, no500(st), JSON.stringify(tally(st)));
    check(`${F}: leave racing an expense split for the leaver -> a departed member never holds a split (${N}/${N})`, leaked === 0, `leaked=${leaked}/${N} ${JSON.stringify(tally(st))}`);
  }
}

// ---------------------------------------------------------------------------------------------
async function ledgerMembershipRace() {
  const F = "ledger-membership-race";
  {
    const st = []; let leaked = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, c, g } = await team("lmr", 3, { promote: [1] });
      const [rm, ex] = await Promise.all([
        removeMember(a, g, c),
        post(b, "/api/expenses", { amount: 90, description: `cc-lmr-${RUN}`, groupId: g }),
      ]);
      st.push(rm.status, ex.status);
      if (ex.status === 201 && rm.status === 200) {
        const outsiders = num(`select count(*) from "ExpenseSplit" s where s."expenseId"=${q(ex.json?.id)} and not exists (select 1 from "GroupMember" m where m."groupId"=${q(g)} and m."userId"=s."userId")`);
        if (outsiders > 0) leaked++;
      }
    }
    check(`${F}: equal-split expense POST racing a member removal -> never 500`, no500(st), JSON.stringify(tally(st)));
    check(`${F}: after expense-vs-removal race every split userId is a current member or the removal failed (${N}/${N})`, leaked === 0, `leaked=${leaked}/${N} ${JSON.stringify(tally(st))}`);
  }
  {
    const st = []; let leaked = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, c, g } = await team("lms", 3, { promote: [1] });
      const [rm, se] = await Promise.all([
        removeMember(a, g, c),
        post(b, "/api/settlements", { amount: 10, groupId: g, payerId: c.id, receiverId: a.id }),
      ]);
      st.push(rm.status, se.status);
      const cRows = num(`select count(*) from "Settlement" where "groupId"=${q(g)} and ("payerId"=${q(c.id)} or "receiverId"=${q(c.id)})`);
      if (!isMember(g, c) && cRows > 0) leaked++;
    }
    check(`${F}: settlement POST (removed member pays) racing the removal -> never 500`, no500(st), JSON.stringify(tally(st)));
    check(`${F}: after settlement-vs-removal race a removed member never has a settlement row (${N}/${N})`, leaked === 0, `leaked=${leaked}/${N} ${JSON.stringify(tally(st))}`);
  }
}

// ---------------------------------------------------------------------------------------------
async function ledgerVsGroupDelete() {
  const F = "ledger-vs-group-delete-p2003";
  const postSt = [], delSt = [];
  let delOkButPosted = 0, delRefusedButMissing = 0;
  for (let i = 0; i < N; i++) {
    const { a, b, g } = await team("gdel", 2);
    const kinds = [
      () => post(b, "/api/expenses", { amount: 30, description: `cc-gdel-${RUN}`, groupId: g }),
      () => post(b, "/api/settlements", { amount: 5, groupId: g, payerId: b.id, receiverId: a.id }),
      () => post(b, `/api/groups/${g}/expenses`, { amount: 30, description: `cc-gdel-${RUN}` }),
      () => post(b, `/api/groups/${g}/settlements`, { amount: 5, payerId: b.id, receiverId: a.id }),
    ];
    const d = del(a, `/api/groups/${g}`);
    const posts = [];
    for (let k = 0; k < 12; k++) {
      await sleep(4);
      posts.push(kinds[k % 4]());
    }
    const [dr, ...prs] = await Promise.all([d, ...posts]);
    delSt.push(dr.status);
    postSt.push(...prs.map((r) => r.status));
    if (dr.status === 200 && prs.some((r) => r.status === 201)) delOkButPosted++;
    if (dr.status === 409 && (!groupExists(g) || prs.some((r) => r.status !== 201))) delRefusedButMissing++;
  }
  check(`${F}: expense/settlement POSTs (main + legacy) racing a group DELETE -> never 500`, no500([...postSt, ...delSt]), `posts=${JSON.stringify(tally(postSt))} del=${JSON.stringify(tally(delSt))}`);
  check(`${F}: POSTs racing a group DELETE -> each is 201 or 404`, postSt.every((s) => s === 201 || s === 404), JSON.stringify(tally(postSt)));
  check(`${F}: group DELETE racing ledger POSTs -> 200 or 409`, delSt.every((s) => s === 200 || s === 409), JSON.stringify(tally(delSt)));
  check(`${F}: group DELETE 200 -> no racing POST reported 201 (a committed row would make it 409)`, delOkButPosted === 0, `iterations=${delOkButPosted}/${N}`);
  check(`${F}: group DELETE 409 -> group still exists and every racing POST is 201`, delRefusedButMissing === 0, `iterations=${delRefusedButMissing}/${N}`);
}

// ---------------------------------------------------------------------------------------------
async function membershipP2025() {
  const F = "membership-mutation-p2025";
  {
    const pairs = []; let bad = 0;
    for (let i = 0; i < N; i++) {
      const { a, b, c, g } = await team("p25rm", 3, { promote: [1] });
      const rs = await Promise.all([removeMember(a, g, c), removeMember(b, g, c)]);
      pairs.push(pair(rs));
      if (isMember(g, c) || num(`select count(*) from "Activity" where type='MEMBER_REMOVED' and "groupId"=${q(g)}`) !== 1) bad++;
    }
    check(`${F}: two admins remove the same member at once -> one 200 and one 404, never 500 (${N}/${N})`, pairs.every((p) => p === "200,404"), JSON.stringify(tally(pairs)));
    check(`${F}: double remove -> member gone and exactly one MEMBER_REMOVED activity`, bad === 0, `bad=${bad}/${N}`);
  }
  {
    const pst = [], rst = [];
    for (let i = 0; i < N; i++) {
      const { a, b, c, g } = await team("p25pr", 3, { promote: [1] });
      const [p, r] = await Promise.all([patchRole(a, g, c, "ADMIN"), removeMember(b, g, c)]);
      pst.push(p.status); rst.push(r.status);
    }
    check(`${F}: role PATCH racing removal of the same member -> never 500`, no500([...pst, ...rst]), `patch=${JSON.stringify(tally(pst))} remove=${JSON.stringify(tally(rst))}`);
    check(`${F}: role PATCH racing removal -> PATCH is 200 or 404`, pst.every((s) => s === 200 || s === 404), JSON.stringify(tally(pst)));
  }
  {
    const pst = [], lst = []; let still = 0;
    for (let i = 0; i < N; i++) {
      const { a, c, g } = await team("p25pl", 3);
      const [p, l] = await Promise.all([patchRole(a, g, c, "ADMIN"), leave(c, g)]);
      pst.push(p.status); lst.push(l.status);
      if (isMember(g, c)) still++;
    }
    check(`${F}: role PATCH racing the target leaving -> never 500`, no500([...pst, ...lst]), `patch=${JSON.stringify(tally(pst))} leave=${JSON.stringify(tally(lst))}`);
    check(`${F}: role PATCH racing leave -> leave 200 and member gone, PATCH 200 or 404`,
      lst.every((s) => s === 200) && pst.every((s) => s === 200 || s === 404) && still === 0, `still=${still}`);
  }
  {
    const pst = [], dst = [];
    for (let i = 0; i < N; i++) {
      const { a, b, g } = await team("p25gd", 2, { promote: [1] });
      const [p, d] = await Promise.all([
        call(`/api/groups/${g}`, { method: "PUT", bearer: b.token, body: { name: `cc-renamed-${RUN}` } }),
        del(a, `/api/groups/${g}`),
      ]);
      pst.push(p.status); dst.push(d.status);
    }
    check(`${F}: group PUT racing group DELETE -> never 500`, no500([...pst, ...dst]), `put=${JSON.stringify(tally(pst))} del=${JSON.stringify(tally(dst))}`);
    check(`${F}: group PUT racing DELETE of an empty group -> PUT 200 or 404, DELETE 200`,
      pst.every((s) => s === 200 || s === 404) && dst.every((s) => s === 200), `put=${JSON.stringify(tally(pst))} del=${JSON.stringify(tally(dst))}`);
  }
  {
    const pairs = [];
    for (let i = 0; i < N; i++) {
      const { a, g } = await team("p25dd", 1);
      pairs.push(pair(await Promise.all([del(a, `/api/groups/${g}`), del(a, `/api/groups/${g}`)])));
    }
    check(`${F}: double-click group DELETE -> one 200 and one 404, never 500 (${N}/${N})`, pairs.every((p) => p === "200,404"), JSON.stringify(tally(pairs)));
  }
}

// ---------------------------------------------------------------------------------------------
async function addMemberDeletedGroup() {
  const F = "add-member-deleted-group-message";
  {
    const { a, g } = await team("amd", 1);
    const d = await del(a, `/api/groups/${g}`);
    const m = await post(a, `/api/groups/${g}/members`, { emails: [pool[2].email] });
    const p = await post(a, `/api/groups/${g}/members/placeholder`, { name: `Guest ${RUN}` });
    check(`${F}: add member by email to a deleted group -> 404 'Group not found'`, d.status === 200 && m.status === 404 && m.json?.message === "Group not found", `del=${d.status} add=${m.status} ${m.text.slice(0, 100)}`);
    check(`${F}: add guest to a deleted group -> 404 'Group not found'`, p.status === 404 && p.json?.message === "Group not found", `${p.status} ${p.text.slice(0, 100)}`);
    check(`${F}: nothing was stored for the deleted group`, num(`select count(*) from "GroupMember" where "groupId"=${q(g)}`) === 0, "");
  }
  {
    const gst = [], mst = [], dst = [];
    for (let i = 0; i < N; i++) {
      const { a, g } = await team("amdr", 2);
      const [p, m, d] = await Promise.all([
        post(a, `/api/groups/${g}/members/placeholder`, { name: `Guest ${RUN}` }),
        post(a, `/api/groups/${g}/members`, { emails: [pool[2].email] }),
        del(a, `/api/groups/${g}`),
      ]);
      gst.push(p.status); mst.push(m.status); dst.push(d.status);
    }
    check(`${F}: guest add racing group DELETE -> 201 or 404 (never 400 archived, never 500)`, gst.every((s) => s === 201 || s === 404), JSON.stringify(tally(gst)));
    check(`${F}: member add racing group DELETE -> 201 or 404 (never 400, never 500)`, mst.every((s) => s === 201 || s === 404), JSON.stringify(tally(mst)));
    check(`${F}: group DELETE racing adds to an empty group -> 200`, dst.every((s) => s === 200), JSON.stringify(tally(dst)));
  }
}

// ---------------------------------------------------------------------------------------------
async function expenseRaces() {
  const M = 8;
  const { a, b, c, g } = await team("exr", 3);
  const newExpense = async (desc) => {
    const r = await post(a, "/api/expenses", { amount: 30, description: desc, groupId: g });
    if (r.status !== 201) throw new Error(`expense create ${r.status} ${r.text.slice(0, 100)}`);
    return r.json.id;
  };
  {
    const F = "expense-delete-race";
    const pairs = []; let badActs = 0, left = 0;
    for (let i = 0; i < M; i++) {
      const desc = `cc-exdel-${i}-${RUN}`;
      const id = await newExpense(desc);
      pairs.push(pair(await Promise.all([del(a, `/api/expenses/${id}`), del(a, `/api/expenses/${id}`)])));
      if (num(`select count(*) from "Activity" where type='EXPENSE_DELETED' and "groupId"=${q(g)} and metadata->>'description'=${q(desc)}`) !== 1) badActs++;
      if (num(`select count(*) from "Expense" where id=${q(id)}`) !== 0) left++;
    }
    check(`${F}: the adder DELETEs the same group expense twice at once -> one 200 and one 404, never 500 (${M}/${M})`, pairs.every((p) => p === "200,404"), JSON.stringify(tally(pairs)));
    check(`${F}: concurrent group expense DELETE -> exactly one EXPENSE_DELETED activity (${M}/${M})`, badActs === 0, `iterationsWithWrongCount=${badActs}/${M}`);
    check(`${F}: concurrent group expense DELETE -> expense row gone`, left === 0, `left=${left}`);
  }
  {
    const F = "expense-put-race";
    const pst = [], dst = []; let left = 0, both = 0, stale = 0;
    for (let i = 0; i < M; i++) {
      const desc = `cc-exput-${i}-${RUN}`;
      const edited = `cc-exput-ed-${i}-${RUN}`;
      const id = await newExpense(desc);
      const [p, d] = await Promise.all([
        call(`/api/expenses/${id}`, { method: "PUT", bearer: a.token, body: { amount: 40, description: edited, category: "FOOD" } }),
        del(a, `/api/expenses/${id}`),
      ]);
      pst.push(p.status); dst.push(d.status);
      if (num(`select count(*) from "Expense" where id=${q(id)}`) + num(`select count(*) from "ExpenseSplit" where "expenseId"=${q(id)}`) !== 0) left++;
      // The DELETE locks the expense row before reading it, so after a winning PUT it logs the edited row.
      if (p.status === 200 && d.status === 200) {
        both++;
        const logged = sql(`select (metadata->>'description') || '|' || (metadata->>'amount') from "Activity" where type='EXPENSE_DELETED' and "groupId"=${q(g)} and metadata->>'description' in (${q(desc)}, ${q(edited)})`);
        if (logged !== `${edited}|40`) stale++;
      }
    }
    check(`${F}: PUT and DELETE both 200 -> EXPENSE_DELETED logs the edited description and amount`, stale === 0, `both-200=${both} stale=${stale}`);
    check(`${F}: group expense PUT racing DELETE -> never 500`, no500([...pst, ...dst]), `put=${JSON.stringify(tally(pst))} del=${JSON.stringify(tally(dst))}`);
    check(`${F}: PUT racing DELETE -> PUT 200 or 404, DELETE 200`, pst.every((s) => s === 200 || s === 404) && dst.every((s) => s === 200), `put=${JSON.stringify(tally(pst))} del=${JSON.stringify(tally(dst))}`);
    check(`${F}: PUT racing DELETE -> no expense or orphan split rows remain`, left === 0, `left=${left}`);
  }
  {
    const st = []; let bad = 0;
    for (let i = 0; i < M; i++) {
      const id = await newExpense(`cc-exputs-${i}-${RUN}`);
      const rs = await Promise.all([
        call(`/api/expenses/${id}`, { method: "PUT", bearer: a.token, body: { amount: 60, description: "A edit", category: "FOOD", splits: [{ userId: a.id, amount: 60 }] } }),
        call(`/api/expenses/${id}`, { method: "PUT", bearer: a.token, body: { amount: 90, description: "B edit", category: "FOOD", splits: [{ userId: b.id, amount: 45 }, { userId: c.id, amount: 45 }] } }),
      ]);
      st.push(...rs.map((r) => r.status));
      const [amt, sum] = sql(`select e.amount || '|' || (select coalesce(sum(s.amount),0) from "ExpenseSplit" s where s."expenseId"=e.id) from "Expense" e where e.id=${q(id)}`).split("|").map(Number);
      if (Math.abs(amt - sum) > 0.005) bad++;
    }
    check("expense-put-race (regression): two concurrent PUTs by the adder -> both 200 and stored splits always sum to the amount",
      st.every((s) => s === 200) && bad === 0, `${JSON.stringify(tally(st))} inconsistent=${bad}`);
  }
}

// A solo expense has no group lock, so its row-lock wait is bounded by its own lock_timeout (5s):
// a writer blocked behind a long holder gets a retryable 503 at ~5s instead of waiting it out.
async function soloRowLockTimeout() {
  // Well above 5s + request latency: under a full-suite load a request can reach Postgres seconds
  // late, and a 9s hold then ended inside its 5s window, so it got the lock instead of timing out.
  const HOLD_S = 14;
  const a = await freshUser("slt-a"), b = await freshUser("slt-b");
  const desc = `cc-slt-${RUN}`;
  const created = await post(a, "/api/expenses", { amount: 20, description: desc, groupId: null, splits: [{ userId: a.id, amount: 10 }, { userId: b.id, amount: 10 }] });
  if (created.status !== 201) throw new Error(`solo expense create ${created.status} ${created.text.slice(0, 100)}`);
  const id = created.json.id;
  const appName = `e2e-slt-${RUN}`;
  const holder = spawn("psql", ["-h", "localhost", "-p", process.env.E2E_PG_PORT ?? "55432", "-U", "postgres", "-d", "splitkaro_test", "-q", "-c",
    `begin; select id from "Expense" where id = ${q(id)} for update; select pg_sleep(${HOLD_S}); commit;`],
    { stdio: "ignore", env: { ...process.env, PGAPPNAME: appName } });
  const exited = new Promise((resolve) => holder.on("exit", resolve));
  for (let i = 0; i < 40 && num(`select count(*) from pg_stat_activity where application_name = ${q(appName)} and state = 'active'`) === 0; i++) await sleep(50);
  const started = Date.now();
  const timed = async (req) => { const r = await req; return { r, ms: Date.now() - started }; };
  const [put, removed] = await Promise.all([
    timed(call(`/api/expenses/${id}`, { method: "PUT", bearer: a.token, body: { amount: 30, description: `${desc} ed`, splits: [{ userId: a.id, amount: 15 }, { userId: b.id, amount: 15 }] } })),
    timed(del(a, `/api/expenses/${id}`)),
  ]);
  const heldStill = Date.now() - started < (HOLD_S - 1) * 1000;
  await exited;
  const stored = sql(`select description || '|' || amount from "Expense" where id = ${q(id)}`);
  for (const [label, { r, ms }] of [["PUT", put], ["DELETE", removed]]) {
    check(`solo-row-lock-timeout: solo ${label} blocked behind an external row lock -> 503 with Retry-After in ~5s, not after the ${HOLD_S}s hold`,
      r.status === 503 && r.headers.get("retry-after") !== null && ms >= 4000 && ms < (HOLD_S - 1) * 1000 && heldStill, `status=${r.status} ms=${ms} retryAfter=${r.headers.get("retry-after")}`);
  }
  check("solo-row-lock-timeout: the timed-out PUT and DELETE commit nothing (expense unchanged)", stored === `${desc}|20`, `stored=${stored}`);
  const after = await call(`/api/expenses/${id}`, { method: "PUT", bearer: a.token, body: { amount: 30, description: `${desc} ed`, splits: [{ userId: a.id, amount: 15 }, { userId: b.id, amount: 15 }] } });
  check("solo-row-lock-timeout: once the lock is released, the same PUT -> 200", after.status === 200, `status=${after.status}`);
}

// ---------------------------------------------------------------------------------------------
async function idempotency() {
  const A = await freshUser("idA");
  const B = await freshUser("idB");
  const G1 = await createGroup(A, `cc-idem1-${RUN}`);
  const G2 = await createGroup(A, `cc-idem2-${RUN}`);
  for (const g of [G1, G2]) {
    const r = await addMembers(A, g, [B]);
    if (r.status !== 201) throw new Error(`idem setup add ${r.status}`);
    const p = await patchRole(A, g, B, "ADMIN");
    if (p.status !== 200) throw new Error(`idem setup promote ${p.status}`);
  }

  let tagSeq = 0, keySeq = 0, amtSeq = 0;
  const newTag = (s) => `cc-${s}-${RUN}-${++tagSeq}`;
  const newKey = () => `k-${RUN}-${++keySeq}-x`;
  const amounts = new Map();
  const amtFor = (t) => { if (!amounts.has(t)) amounts.set(t, 300 + ++amtSeq); return amounts.get(t); };
  const targets = new Map();
  const target = async (t) => { if (!targets.has(t)) targets.set(t, await freshUser("idt")); return targets.get(t); };

  const descCount = (table) => (t, { g } = {}) =>
    num(`select count(*) from "${table}" where description = ${q(t)}${g ? ` and "groupId" = ${q(g)}` : ""}`);
  const settleCount = (t, { g = G1 } = {}) => num(`select count(*) from "Settlement" where "groupId" = ${q(g)} and amount = ${amtFor(t)}`);

  const routes = [
    {
      name: "POST /api/expenses (group)", path: () => "/api/expenses",
      body: async (t) => ({ amount: 30, description: t, groupId: G1, splits: [{ userId: A.id, amount: 15 }, { userId: B.id, amount: 15 }] }),
      bad: async (t) => ({ amount: 30, description: "", groupId: G1, splits: [{ userId: A.id, amount: 15 }, { userId: B.id, amount: 15 }], t }),
      count: descCount("Expense"),
    },
    {
      name: "POST /api/groups/:id/expenses (legacy)", groupPath: true, path: (g) => `/api/groups/${g}/expenses`,
      body: async (t) => ({ amount: 30, description: t }),
      bad: async (t) => ({ amount: 30, description: "", t }),
      count: (t, { g } = {}) => descCount("Expense")(t, { g: g ?? G1 }),
    },
    {
      name: "POST /api/settlements", path: () => "/api/settlements",
      body: async (t) => ({ amount: amtFor(t), groupId: G1, payerId: B.id, receiverId: A.id }),
      bad: async (t) => ({ amount: 0, groupId: G1, payerId: B.id, receiverId: A.id, t }),
      count: settleCount,
    },
    {
      name: "POST /api/groups/:id/settlements (legacy)", groupPath: true, path: (g) => `/api/groups/${g}/settlements`,
      body: async (t) => ({ amount: amtFor(t), payerId: B.id, receiverId: A.id }),
      bad: async (t) => ({ amount: 0, payerId: B.id, receiverId: A.id, t }),
      count: settleCount,
    },
    {
      name: "POST /api/personal/transactions", path: () => "/api/personal/transactions",
      body: async (t) => ({ amount: 12, description: t, type: "EXPENSE" }),
      bad: async (t) => ({ amount: 0, description: t, type: "EXPENSE" }),
      count: descCount("PersonalTransaction"),
    },
    {
      name: "POST /api/personal/transactions/batch", path: () => "/api/personal/transactions/batch",
      body: async (t) => ({ expenses: [{ amount: 5, description: t, type: "EXPENSE" }] }),
      bad: async (t) => ({ expenses: [{ amount: 0, description: t, type: "EXPENSE" }] }),
      count: descCount("PersonalTransaction"),
    },
    {
      name: "POST /api/groups", path: () => "/api/groups",
      body: async (t) => ({ name: t }),
      bad: async (t) => ({ name: "", t }),
      count: (t) => num(`select count(*) from "Group" where name = ${q(t)}`),
    },
    {
      name: "POST /api/groups/:id/members/placeholder", groupPath: true, path: (g) => `/api/groups/${g}/members/placeholder`,
      body: async (t) => ({ name: t }),
      bad: async (t) => ({ name: "", t }),
      count: (t, { g = G1 } = {}) => num(`select count(*) from "GroupMember" m join "User" u on u.id = m."userId" where m."groupId" = ${q(g)} and u.name = ${q(t)} and u."isPlaceholder"`),
    },
    {
      name: "POST /api/solo/guests", path: () => "/api/solo/guests",
      body: async (t) => ({ name: t }),
      bad: async (t) => ({ name: "", t }),
      count: (t) => num(`select count(*) from "User" where name = ${q(t)} and "isPlaceholder"`),
    },
    {
      name: "POST /api/groups/:id/members", groupPath: true, members: true, path: (g) => `/api/groups/${g}/members`,
      body: async (t) => ({ emails: [(await target(t)).email] }),
      bad: async (t) => ({ emails: [], t }),
      count: async (t, { g = G1 } = {}) => num(`select count(*) from "GroupMember" where "groupId" = ${q(g)} and "userId" = ${q((await target(t)).id)}`),
    },
  ];

  const isReplay = (r) => r.headers.get("idempotent-replayed") === "true";
  const inProgress = (r) =>
    r.status === 409 && r.json?.code === "IDEMPOTENCY_IN_PROGRESS" &&
    r.json?.message === "This request is already being processed" && r.headers.get("retry-after") === "1";

  for (const R of routes) {
    const label = R.name;
    try {
      // Sequential replay.
      {
        const t = newTag("seq"), k = newKey(), body = await R.body(t), path = R.path(G1);
        const r1 = await post(A, path, body, k);
        const r2 = await post(A, path, body, k);
        check(`${label}: first POST with Idempotency-Key -> 201, no Idempotent-Replayed header`, r1.status === 201 && !isReplay(r1), `${r1.status} ${r1.text.slice(0, 120)}`);
        check(`${label}: same key+body again -> identical status and body`, r2.status === r1.status && sameJson(r2.json, r1.json), `${r1.status}/${r2.status} ${r2.text.slice(0, 120)}`);
        check(`${label}: same key+body again -> header Idempotent-Replayed: true`, isReplay(r2), `header=${r2.headers.get("idempotent-replayed")}`);
        check(`${label}: same key+body twice -> exactly one row stored`, (await R.count(t)) === 1, `rows=${await R.count(t)}`);

        if (R.groupPath) {
          const before = await R.count(t, { g: G2 });
          const r3 = await post(A, R.path(G2), body, k);
          const added = (await R.count(t, { g: G2 })) - before;
          check(`${label}: same key+body on another group's path -> processed independently (201 in that group, not replayed)`,
            r3.status === 201 && !isReplay(r3) && added === 1, `${r3.status} replay=${isReplay(r3)} added=${added} ${r3.text.slice(0, 100)}`);
        }

        if (R.members) {
          const t2 = newTag("oth");
          const r4 = await post(B, path, await R.body(t2), k);
          check(`${label}: same key by another user -> processed independently (201, not replayed, no 422)`,
            r4.status === 201 && !isReplay(r4) && (await R.count(t2)) === 1, `${r4.status} ${r4.text.slice(0, 100)}`);
        } else {
          const before = await R.count(t);
          const r4 = await post(B, path, body, k);
          const added = (await R.count(t)) - before;
          check(`${label}: same key+body by another user -> processed independently (201, not replayed, own row)`,
            r4.status === 201 && !isReplay(r4) && added === 1, `${r4.status} replay=${isReplay(r4)} added=${added} ${r4.text.slice(0, 100)}`);
        }
      }
      // Concurrent duplicates.
      {
        const t = newTag("conc"), k = newKey(), body = await R.body(t), path = R.path(G1);
        const rs = await Promise.all([1, 2, 3].map(() => post(A, path, body, k)));
        const fresh = rs.filter((r) => r.status === 201 && !isReplay(r));
        const winner = fresh[0];
        const othersOk = rs.filter((r) => r !== winner).every((r) =>
          inProgress(r) || (winner && r.status === winner.status && isReplay(r) && sameJson(r.json, winner.json)));
        check(`${label}: 3 concurrent same-key POSTs -> one fresh 201, others 409 IDEMPOTENCY_IN_PROGRESS (Retry-After: 1) or a replay`,
          fresh.length === 1 && othersOk, `statuses=${rs.map((r) => `${r.status}${isReplay(r) ? "R" : ""}${r.json?.code ? ":" + r.json.code : ""}`).join(",")}`);
        check(`${label}: 3 concurrent same-key POSTs -> exactly one row stored`, (await R.count(t)) === 1, `rows=${await R.count(t)}`);
      }
      // Same key, different body.
      {
        const t1 = newTag("re1"), t2 = newTag("re2"), k = newKey(), path = R.path(G1);
        const r1 = await post(A, path, await R.body(t1), k);
        const r2 = await post(A, path, await R.body(t2), k);
        check(`${label}: same key with a different body -> 422 IDEMPOTENCY_KEY_REUSED, second body not stored`,
          r1.status === 201 && r2.status === 422 && r2.json?.code === "IDEMPOTENCY_KEY_REUSED" &&
          r2.json?.message === "Idempotency-Key was already used for a different request" && (await R.count(t2)) === 0,
          `${r1.status}/${r2.status} ${r2.text.slice(0, 120)} rows2=${await R.count(t2)}`);
      }
      // A 400 original releases the key.
      {
        const t = newTag("rel"), k = newKey(), path = R.path(G1);
        const r1 = await post(A, path, await R.bad(t), k);
        const r2 = await post(A, path, await R.body(t), k);
        check(`${label}: invalid body with a key -> 400`, r1.status === 400, `${r1.status} ${r1.text.slice(0, 100)}`);
        check(`${label}: 400 original releases the key -> corrected retry with the same key 201 (not replayed), one row`,
          r2.status === 201 && !isReplay(r2) && (await R.count(t)) === 1, `${r2.status} ${r2.text.slice(0, 100)} rows=${await R.count(t)}`);
      }
      // Invalid keys.
      for (const [kLabel, bad] of [["'short'", "short"], ["'has space'", "has space"], ["129 chars", "x".repeat(129)]]) {
        const t = newTag("inv");
        const r = await post(A, R.path(G1), await R.body(t), bad);
        check(`${label}: Idempotency-Key ${kLabel} -> 400 'Invalid Idempotency-Key', nothing stored`,
          r.status === 400 && r.json?.message === "Invalid Idempotency-Key" && (await R.count(t)) === 0,
          `${r.status} ${r.text.slice(0, 100)} rows=${await R.count(t)}`);
      }
      // No header: unchanged.
      {
        const t = newTag("noh"), body = await R.body(t), path = R.path(G1);
        const r1 = await post(A, path, body);
        const r2 = await post(A, path, body);
        if (R.members) {
          check(`${label}: no Idempotency-Key -> unchanged (201 then 400 already in group, one membership)`,
            r1.status === 201 && r2.status === 400 && (await R.count(t)) === 1, `${r1.status}/${r2.status} rows=${await R.count(t)}`);
        } else {
          check(`${label}: no Idempotency-Key -> unchanged, two POSTs both 201 and two rows stored`,
            r1.status === 201 && r2.status === 201 && !isReplay(r2) && (await R.count(t)) === 2, `${r1.status}/${r2.status} rows=${await R.count(t)}`);
        }
      }
    } catch (error) {
      check(`${label}: idempotency checks ran without crashing`, false, String(error?.stack ?? error).slice(0, 300));
    }
  }

  // Individual payment branch of POST /api/expenses.
  {
    const t = newTag("solo"), k = newKey();
    const body = { amount: 40, description: t, splits: [{ userId: A.id, amount: 20 }, { userId: B.id, amount: 20 }] };
    const r1 = await post(A, "/api/expenses", body, k);
    const r2 = await post(A, "/api/expenses", body, k);
    check("POST /api/expenses (individual payment): same key+body twice -> identical replay with Idempotent-Replayed: true, one row",
      r1.status === 201 && r2.status === 201 && isReplay(r2) && sameJson(r1.json, r2.json) && descCount("Expense")(t) === 1,
      `${r1.status}/${r2.status} replay=${isReplay(r2)} rows=${descCount("Expense")(t)}`);
  }

  // Double settle with the same key.
  {
    const st = []; let dup = 0;
    for (let i = 0; i < N; i++) {
      const t = newTag("dset"), k = newKey();
      const body = { amount: amtFor(t), groupId: G1, payerId: B.id, receiverId: A.id };
      const rs = await Promise.all([post(B, "/api/settlements", body, k), post(B, "/api/settlements", body, k)]);
      st.push(...rs.map((r) => `${r.status}${isReplay(r) ? "R" : ""}`));
      if (settleCount(t) !== 1) dup++;
    }
    check(`double-settle: two concurrent identical settle POSTs with the same Idempotency-Key -> never 500`, !st.some((s) => s.startsWith("500")), JSON.stringify(tally(st)));
    check(`double-settle: two concurrent identical settle POSTs with the same Idempotency-Key -> exactly one Settlement row (${N}/${N})`, dup === 0, `dupIterations=${dup}/${N} ${JSON.stringify(tally(st))}`);
  }
}

export default async function run() {
  pool = [await freshUser("p1"), await freshUser("p2"), await freshUser("p3")];
  await section("regressions", regressions);
  await section("q9-3-membership-races", q93Races);
  await section("ledger-membership-race", ledgerMembershipRace);
  await section("ledger-vs-group-delete-p2003", ledgerVsGroupDelete);
  await section("membership-mutation-p2025", membershipP2025);
  await section("add-member-deleted-group-message", addMemberDeletedGroup);
  await section("expense races", expenseRaces);
  await section("solo-row-lock-timeout", soloRowLockTimeout);
  await section("idempotency", idempotency);
}

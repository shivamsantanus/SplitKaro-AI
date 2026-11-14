// Account deletion (Phase 11): DELETE /api/me anonymises the caller, only while every balance is
// settled. Every user and group here is created by this area, so other areas are not disturbed.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { BASE, RUN, addMembers, call, check, createGroup, makeUser, q, redis, sql, webCookie } from "../e2e-security/lib.mjs";

const INTERVAL = Number(process.env.REALTIME_REVALIDATE_MS) || 60000;
const CLOSE_BUDGET = 2 * INTERVAL + 2000;
const DELETED = "Deleted user";
const UNSETTLED = "Settle all your balances before deleting your account";
const GONE = "One or more participants no longer exist";
const PARTICIPANT_DELETED = "This payment involves a deleted account";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (s) => Number(sql(s));
const show = (res) => `${res.status} ${(res.text ?? "").slice(0, 200)}`;
let seq = 0;
const user = (tag, opts) => makeUser(`acct-${tag}${++seq}`, opts);

const post = (u, path, body) => call(path, { method: "POST", bearer: u.token, body });
const get = (u, path) => call(path, { bearer: u.token });
const del = (u, path) => call(path, { method: "DELETE", bearer: u.token });
const deleteAccount = (u, init = { body: { confirm: true } }) => call("/api/me", { method: "DELETE", bearer: u.token, ...init });
const groupExpense = (u, g, amount, paidById, splits) =>
  post(u, "/api/expenses", { groupId: g, amount, description: `acct-exp-${RUN}`, paidById, splits });
const soloExpense = (u, amount, paidById, splits) =>
  post(u, "/api/expenses", { amount, description: `acct-solo-${RUN}`, paidById, splits });
const settle = (u, groupId, amount, payerId, receiverId) =>
  post(u, "/api/settlements", { ...(groupId ? { groupId } : {}), amount, payerId, receiverId });
const userRow = (id) =>
  sql(`select name, email, coalesce("upiId",'<null>'), coalesce(password,'<null>'), coalesce("telegramChatId",'<null>'), coalesce("whatsappPhone",'<null>'), "isPlaceholder" from "User" where id=${q(id)}`);
const isMember = (g, uid) => num(`select count(*) from "GroupMember" where "groupId"=${q(g)} and "userId"=${q(uid)}`) === 1;
const groupExists = (g) => num(`select count(*) from "Group" where id=${q(g)}`) === 1;
const checkDeletion = (u) => call("/api/me/deletion", { bearer: u.token });
// GET /api/me/deletion answers what the DELETE's first pass would: the 409's groups and flag, in order.
const sameAsRefusal = (chk, refusal) => chk.status === 200 && chk.json?.allowed === false && refusal.status === 409 &&
  JSON.stringify(chk.json.groups) === JSON.stringify(refusal.json?.groups) && chk.json.hasIndividualBalances === refusal.json?.hasIndividualBalances;
// Every table the deletion writes, plus the people's own rows: a read-only check must leave all of it as it was.
const dbFingerprint = (ids) => {
  const list = ids.map(q).join(",");
  const counts = ["User", "Group", "GroupMember", "Expense", "ExpenseSplit", "Settlement", "Activity", "PersonalTransaction", "MobileSession", "DeviceToken"]
    .map((t) => `(select count(*) from "${t}")`).join("||','||");
  return sql(`select ${counts}||','||(select md5(string_agg(u::text, '|' order by u.id)) from "User" u where id in (${list}))||','||` +
    `(select md5(coalesce(string_agg(m::text, '|' order by m.id), '')) from "GroupMember" m where "userId" in (${list}))||','||` +
    `(select md5(coalesce(string_agg(a.id, '|' order by a.id), '')) from "Activity" a where "userId" in (${list}))`);
};

async function waitUntil(fn, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() >= end) return false;
    await sleep(stepMs);
  }
}

function openStream({ bearer, cookie }) {
  const ctrl = new AbortController();
  const s = { frames: [], closedAt: null, status: null };
  const headers = { "X-Forwarded-For": `e2e-acct-${RUN}`, Accept: "text/event-stream" };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (cookie) headers.Cookie = cookie;
  (async () => {
    const res = await fetch(BASE + "/api/events", { headers, signal: ctrl.signal, redirect: "manual" });
    s.status = res.status;
    if (!res.body) { s.closedAt = Date.now(); return; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = "message";
        const data = [];
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        let parsed = data.join("\n");
        try { parsed = JSON.parse(parsed); } catch {}
        s.frames.push({ event, data: parsed });
      }
    }
    s.closedAt = Date.now();
  })().catch(() => { if (s.closedAt === null) s.closedAt = Date.now(); });
  s.has = (event, pred = () => true) => s.frames.some((f) => f.event === event && pred(f.data ?? {}));
  s.connected = () => waitUntil(() => s.has("connected") || s.closedAt !== null, 15000);
  s.close = () => ctrl.abort();
  return s;
}

async function subscribe(channels) {
  const sub = (await redis()).duplicate();
  sub.on("error", () => {});
  await sub.connect();
  const got = [];
  await sub.subscribe(channels, (message, channel) => {
    try { got.push({ channel, ...JSON.parse(message) }); } catch {}
  });
  return { got, close: () => sub.quit().catch(() => {}) };
}

// Whole paise per counterpart, and group transfers: names are left out, they are expected to change.
async function balanceView(u, groupId) {
  const res = await get(u, `/api/groups/${groupId}`);
  if (res.status !== 200) return `status ${res.status}`;
  const paise = (a) => Math.round(Number(a) * 100);
  const debts = (res.json.debts ?? []).map((d) => `${d.userId}:${paise(d.amount)}`).sort().join(",");
  const transfers = (res.json.groupDebts ?? []).map((d) => `${d.fromUserId}>${d.toUserId}:${paise(d.amount)}`).sort().join(",");
  return `debts[${debts}] transfers[${transfers}]`;
}

async function listView(u) {
  const res = await get(u, "/api/groups");
  if (res.status !== 200 || !Array.isArray(res.json)) return `status ${res.status}`;
  return res.json
    .map((g) => `${g.id}:${Math.round(g.yourBalance * 100)}:${(g.debts ?? []).map((d) => `${d.userId}=${Math.round(d.amount * 100)}`).sort().join("|")}`)
    .sort()
    .join(",");
}

// Every object that names the deleted user by id must carry the anonymised name.
function namesOf(payload, userId) {
  const names = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    if (node.id === userId && typeof node.name === "string") names.push(node.name);
    if (node.userId === userId && node.user && typeof node.user.name === "string") names.push(node.user.name);
    if (node.userId === userId && typeof node.name === "string") names.push(node.name);
    Object.values(node).forEach(walk);
  };
  walk(payload);
  return names;
}

async function devLogin(email) {
  return call("/api/mobile/auth/dev", {
    method: "POST",
    body: { email, password: process.env.DEV_LOGIN_PASSWORD ?? "password" },
    headers: { "X-Forwarded-For": `e2e-acct-relogin-${randomUUID()}` },
  });
}

async function authAndBody() {
  const A = await user("auth");
  check("no auth -> 401", (await call("/api/me", { method: "DELETE", body: { confirm: true } })).status === 401);
  check("garbage bearer -> 401", (await call("/api/me", { method: "DELETE", bearer: "junk", body: { confirm: true } })).status === 401);
  const noAuthCheck = await call("/api/me/deletion");
  check("deletion check: no auth -> 401 {message}", noAuthCheck.status === 401 && noAuthCheck.json?.message === "Unauthorized", show(noAuthCheck));
  check("deletion check: garbage bearer -> 401", (await call("/api/me/deletion", { bearer: "junk" })).status === 401);
  const emptyCheck = await checkDeletion(A);
  check("deletion check: empty account -> 200 exactly {allowed:true, groups:[], hasIndividualBalances:false}",
    emptyCheck.status === 200 && JSON.stringify(emptyCheck.json) === JSON.stringify({ allowed: true, groups: [], hasIndividualBalances: false }), show(emptyCheck));
  const bad = [
    ["no body", {}],
    ["empty object", { body: {} }],
    ["confirm false", { body: { confirm: false } }],
    ["confirm string", { body: { confirm: "true" } }],
    ["confirm 1", { body: { confirm: 1 } }],
    ["confirm null", { body: { confirm: null } }],
    ["array body", { rawBody: "[true]" }],
    ["JSON null", { rawBody: "null" }],
    ["non-JSON body", { rawBody: "confirm=true" }],
  ];
  for (const [label, init] of bad) {
    const res = await deleteAccount(A, init);
    check(`${label} -> 400 {message}`, res.status === 400 && typeof res.json?.message === "string", show(res));
  }
  check("bad bodies left the account untouched", userRow(A.id).startsWith(`${A.email.split("@")[0]}|${A.email}|`), userRow(A.id));
  const tooBig = await deleteAccount(A, { rawBody: JSON.stringify({ confirm: true, pad: "x".repeat(300_000) }) });
  check("oversized body -> 400", tooBig.status === 400, show(tooBig));

  // An empty account: nothing to settle, nothing to leave.
  const res = await deleteAccount(A);
  check("empty account -> 200 {message: 'Account deleted'}", res.status === 200 && res.json?.message === "Account deleted", show(res));
  check("...a second call with the same token -> 401", (await deleteAccount(A)).status === 401);
  check("...and the deletion check with it -> 401", (await checkDeletion(A)).status === 401);

  const viaCookie = await user("cookie");
  const cookie = await webCookie(viaCookie);
  const cookieCheck = await call("/api/me/deletion", { cookie });
  check("deletion check with a cookie session -> 200 allowed", cookieCheck.status === 200 && cookieCheck.json?.allowed === true, show(cookieCheck));
  const res2 = await call("/api/me", { method: "DELETE", cookie, body: { confirm: true } });
  check("cookie session can delete -> 200", res2.status === 200, show(res2));
  check("...the old cookie then resolves to no user (GET /api/me 404)", (await call("/api/me", { cookie })).status === 404);
  check("...and DELETE again with it -> 404", (await call("/api/me", { method: "DELETE", cookie, body: { confirm: true } })).status === 404);
  const goneCheck = await call("/api/me/deletion", { cookie });
  check("...and the deletion check with it -> 404 {message: 'User not found'}", goneCheck.status === 404 && goneCheck.json?.message === "User not found", show(goneCheck));
  check("...cookie-deleted row is anonymised", userRow(viaCookie.id).startsWith(`${DELETED}|deleted-${viaCookie.id}@deleted.invalid|`), userRow(viaCookie.id));
}

async function fullScenario() {
  const ownerName = `Acct Owner ${RUN}`;
  const A = await user("owner", { name: ownerName, upiId: `owner${RUN}@okbank` });
  const B = await user("bee");
  const C = await user("cee");
  const D = await user("dee");
  const chatId = `9${Date.now()}`;
  const phone = `91${Date.now()}`.slice(0, 12);
  sql(`update "User" set "telegramChatId"=${q(chatId)}, "whatsappPhone"=${q(phone)}, password='hash' where id=${q(A.id)}`);

  // G1: A owes B 50 (unsettled). G2: A admin, B then C joined; settled. G3: A and C both admins; settled.
  // G4: A alone with a group guest who owes A. G5: A is a legacy former member who owes B 20.
  const G1 = await createGroup(B, `acct-g1-${RUN}`);
  await addMembers(B, G1, [A]);
  const e1 = await groupExpense(B, G1, 50, B.id, [{ userId: A.id, amount: 50 }]);
  const G2 = await createGroup(A, `acct-g2-${RUN}`);
  await addMembers(A, G2, [B]);
  await sleep(20);
  await addMembers(A, G2, [C]);
  const e2 = await groupExpense(A, G2, 90, A.id, [{ userId: A.id, amount: 30 }, { userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }]);
  const s2a = await settle(B, G2, 30, B.id, A.id);
  const s2b = await settle(C, G2, 30, C.id, A.id);
  // B and C keep a balance between themselves in G2, which must survive untouched.
  const e2c = await groupExpense(B, G2, 40, B.id, [{ userId: C.id, amount: 40 }]);
  const G3 = await createGroup(A, `acct-g3-${RUN}`);
  await addMembers(A, G3, [C]);
  const promoteC = await call(`/api/groups/${G3}/members/${C.id}`, { method: "PATCH", bearer: A.token, body: { role: "ADMIN" } });
  const G4 = await createGroup(A, `acct-g4-${RUN}`);
  const guestRes = await post(A, `/api/groups/${G4}/members/placeholder`, { name: "Group Guest" });
  const groupGuest = guestRes.json?.members?.[0]?.userId;
  const e4 = await groupExpense(A, G4, 100, A.id, [{ userId: groupGuest, amount: 100 }]);
  const G5 = await createGroup(B, `acct-g5-${RUN}`);
  await addMembers(B, G5, [A, D]);
  const e5 = await groupExpense(B, G5, 20, B.id, [{ userId: A.id, amount: 20 }]);
  sql(`delete from "GroupMember" where "groupId"=${q(G5)} and "userId"=${q(A.id)}`);
  const setupOk = [e1, e2, s2a, s2b, e2c, e4, e5].every((r) => r.status === 201) && promoteC.status === 200 && groupGuest;
  check("scenario setup", setupOk, [e1, e2, s2a, s2b, e2c, e4, e5, promoteC].map((r) => r.status).join(","));

  // Individual payments: C paid 50 for A; A paid 60 for a guest and C; A paid 40 for a private guest;
  // A's guest paid 20 for A and C (C owes A's guest 10: a balance with someone outside, blocks too).
  const g1 = (await post(A, "/api/solo/guests", { name: "Private Guest" })).json?.guest?.id;
  const g2 = (await post(A, "/api/solo/guests", { name: "Shared Guest" })).json?.guest?.id;
  const g3 = (await post(A, "/api/solo/guests", { name: "Paying Guest" })).json?.guest?.id;
  const i1 = await soloExpense(C, 50, C.id, [{ userId: A.id, amount: 50 }]);
  const i2 = await soloExpense(A, 60, A.id, [{ userId: g2, amount: 30 }, { userId: C.id, amount: 30 }]);
  const i3 = await soloExpense(A, 40, A.id, [{ userId: g1, amount: 40 }]);
  const i4 = await soloExpense(A, 20, g3, [{ userId: A.id, amount: 10 }, { userId: C.id, amount: 10 }]);
  const pt = await post(A, "/api/personal/transactions", { amount: 120, description: `acct-pt-${RUN}`, type: "EXPENSE" });
  check("individual setup", [i1, i2, i3, i4, pt].every((r) => r.status === 201) && g1 && g2 && g3,
    [i1, i2, i3, i4, pt].map(show).join(" / "));

  const fingerprint = dbFingerprint([A.id, B.id, C.id, D.id]);
  const chk = await checkDeletion(A);
  const chkCookie = await call("/api/me/deletion", { cookie: await webCookie({ ...A, name: ownerName }) });
  check("deletion check changes nothing in the DB", dbFingerprint([A.id, B.id, C.id, D.id]) === fingerprint);
  let res = await deleteAccount(A);
  const groupIds = (res.json?.groups ?? []).map((g) => g.id).sort();
  check("deletion check: unsettled -> allowed:false with the 409's groups and hasIndividualBalances", sameAsRefusal(chk, res), `${show(chk)} / ${show(res)}`);
  check("...the same answer through a cookie session", chkCookie.status === 200 && chkCookie.text === chk.text, show(chkCookie));
  check("...the body is only allowed, groups, hasIndividualBalances", Object.keys(chk.json ?? {}).sort().join(",") === "allowed,groups,hasIndividualBalances");
  check("unsettled -> 409 ACCOUNT_UNSETTLED", res.status === 409 && res.json?.code === "ACCOUNT_UNSETTLED" && res.json?.message === UNSETTLED, show(res));
  check("...groups are exactly G1 and the former-member G5", JSON.stringify(groupIds) === JSON.stringify([G1, G5].sort()), JSON.stringify(res.json?.groups));
  check("...G1 is a member group, G5 is not", res.json?.groups?.find((g) => g.id === G1)?.isMember === true &&
    res.json?.groups?.find((g) => g.id === G5)?.isMember === false && res.json?.groups?.find((g) => g.id === G1)?.name === `acct-g1-${RUN}`);
  check("...hasIndividualBalances true", res.json?.hasIndividualBalances === true);
  check("...nothing changed", userRow(A.id).startsWith(`${ownerName}|${A.email}|`) && isMember(G2, A.id) && groupExists(G4));

  // Settle the groups only: individual balances still block.
  const p1 = await settle(A, G1, 50, A.id, B.id);
  const p5 = await settle(B, G5, 20, A.id, B.id);
  const chk2 = await checkDeletion(A);
  res = await deleteAccount(A);
  check("deletion check: groups settled -> allowed:false, groups [], hasIndividualBalances (same as the 409)", sameAsRefusal(chk2, res) &&
    chk2.json.groups.length === 0 && chk2.json.hasIndividualBalances === true, `${show(chk2)} / ${show(res)}`);
  check("groups settled -> still 409 with groups [] and hasIndividualBalances", res.status === 409 && p1.status === 201 && p5.status === 201 &&
    Array.isArray(res.json?.groups) && res.json.groups.length === 0 && res.json?.hasIndividualBalances === true, `${show(p1)} ${show(p5)} ${show(res)}`);

  // A owes C 50 - 30 = 20: C records it as received. C still owes A's paying guest 10.
  const p6 = await settle(C, null, 20, A.id, C.id);
  res = await deleteAccount(A);
  check("A-C settled, C still owes A's guest -> 409 hasIndividualBalances", p6.status === 201 && res.status === 409 && res.json?.hasIndividualBalances === true, show(res));
  const delI4 = await del(A, `/api/expenses/${i4.json.id}`);
  const settledFingerprint = dbFingerprint([A.id, B.id, C.id, D.id]);
  const chk3 = await checkDeletion(A);
  check("deletion check: everything settled -> allowed:true, groups [], hasIndividualBalances false",
    chk3.status === 200 && JSON.stringify(chk3.json) === JSON.stringify({ allowed: true, groups: [], hasIndividualBalances: false }), show(chk3));
  check("...and an allowed check deletes nothing either", dbFingerprint([A.id, B.id, C.id, D.id]) === settledFingerprint &&
    userRow(A.id).startsWith(`${ownerName}|${A.email}|`) && isMember(G2, A.id) && groupExists(G4));
  res = await deleteAccount(A);
  // Leftover: only A's private guests owe A (G4's guest, g1's 40): none of that blocks.
  check("...after A removes that payment: nothing blocks (409 gone)", delI4.status === 200 && res.status !== 409, show(res));
  return { res, A, B, C, D, G1, G2, G3, G4, G5, g1, g2, g3, groupGuest, i1, i2, i3, p6, chatId, phone, ownerName };
}

async function deletionEffects() {
  // Same scenario, but the final delete is taken apart: state is captured before it.
  const ownerName = `Acct Owner2 ${RUN}`;
  const A = await user("own2", { name: ownerName, upiId: `own2${RUN}@okbank` });
  const B = await user("b2");
  const C = await user("c2");
  const chatId = `8${Date.now()}`;
  const phone = `92${Date.now()}`.slice(0, 12);
  sql(`update "User" set "telegramChatId"=${q(chatId)}, "whatsappPhone"=${q(phone)}, password='hash' where id=${q(A.id)}`);

  const G2 = await createGroup(A, `acct-e2-${RUN}`);
  await addMembers(A, G2, [B]);
  await sleep(20);
  await addMembers(A, G2, [C]);
  await groupExpense(A, G2, 90, A.id, [{ userId: A.id, amount: 30 }, { userId: B.id, amount: 30 }, { userId: C.id, amount: 30 }]);
  await settle(B, G2, 30, B.id, A.id);
  await settle(C, G2, 30, C.id, A.id);
  await groupExpense(B, G2, 40, B.id, [{ userId: C.id, amount: 40 }]);
  const G3 = await createGroup(A, `acct-e3-${RUN}`);
  await addMembers(A, G3, [C]);
  await call(`/api/groups/${G3}/members/${C.id}`, { method: "PATCH", bearer: A.token, body: { role: "ADMIN" } });
  const G4 = await createGroup(A, `acct-e4-${RUN}`);
  const groupGuest = (await post(A, `/api/groups/${G4}/members/placeholder`, { name: "Group Guest" })).json?.members?.[0]?.userId;
  await groupExpense(A, G4, 100, A.id, [{ userId: groupGuest, amount: 100 }]);
  const g1 = (await post(A, "/api/solo/guests", { name: "Private Guest" })).json?.guest?.id;
  const g2 = (await post(A, "/api/solo/guests", { name: "Shared Guest" })).json?.guest?.id;
  const i1 = await soloExpense(C, 50, C.id, [{ userId: A.id, amount: 50 }]);
  const i2 = await soloExpense(A, 60, A.id, [{ userId: g2, amount: 30 }, { userId: C.id, amount: 30 }]);
  const i3 = await soloExpense(A, 40, A.id, [{ userId: g1, amount: 40 }]);
  const p6 = await settle(C, null, 20, A.id, C.id);
  await post(A, "/api/personal/transactions", { amount: 120, description: `acct-pt2-${RUN}`, type: "EXPENSE" });
  check("effects setup", [i1, i2, i3, p6].every((r) => r.status === 201) && groupGuest && g1 && g2, [i1, i2, i3, p6].map(show).join(" / "));

  // Two app installs (one with a push token and a pending ticket), and a web cookie.
  const second = await devLogin(A.email);
  const pushToken = `ExponentPushToken[acct-${RUN}]`;
  const pushRes = await call("/api/mobile/push-token", { method: "PUT", bearer: A.token, body: { token: pushToken, platform: "android", locale: "en" } });
  const deviceTokenId = sql(`select id from "DeviceToken" where token=${q(pushToken)}`);
  sql(`insert into "PushTicket" (id, "createdAt", "deviceTokenId") values (${q(`acct-ticket-${RUN}`)}, now(), ${q(deviceTokenId)})`);
  check("sessions, device token and ticket exist before", second.status === 200 && pushRes.status === 200 &&
    num(`select count(*) from "MobileSession" where "userId"=${q(A.id)}`) === 2 && num(`select count(*) from "PushTicket" where id=${q(`acct-ticket-${RUN}`)}`) === 1,
    `${second.status} ${pushRes.status}`);
  const cookie = await webCookie({ ...A, name: ownerName });

  // Personal Redis entries, and one of B's that must survive.
  const r = await redis();
  const personalKeys = [
    `ratelimit:ai-parse:${A.id}`, `ratelimit:users-find:${A.id}`, `idem:v1:${A.id}:POST:/api/expenses:abc`,
    `personal:summary:${A.id}:0:2026:10:g1`, `personal:insights:${A.id}:0:2026:10`, `groups:${A.id}:active`,
    `friends:${A.id}`, `tg:pending:${chatId}`, `wa:pending:${phone}`, `wa:welcome_token:${phone}`,
  ];
  for (const key of personalKeys) await r.set(key, "1", { EX: 600 });
  await r.set(`idem:v1:${B.id}:POST:/api/expenses:abc`, "1", { EX: 600 });

  // What other people see before the deletion.
  const before = {
    bG2: await balanceView(B, G2), cG2: await balanceView(C, G2), cG3: await balanceView(C, G3),
    bList: await listView(B), cList: await listView(C), cSolo: await balanceView(C, "solo-transactions"),
  };
  const activityRows = (cond) => num(`select count(*) from "Activity" where ${cond}`);
  const cFeedBefore = (await get(C, "/api/activities")).json;

  // Streams: B's (group events, promotion) and A's own (bearer and cookie).
  const bStream = openStream({ bearer: B.token });
  const aStream = openStream({ bearer: A.token });
  const aCookieStream = openStream({ cookie });
  await Promise.all([bStream.connected(), aStream.connected(), aCookieStream.connected()]);
  const bus = await subscribe([`group:${G4}`, `user:${A.id}`, `user:${B.id}`, `group:${G2}`, `group:${G3}`]);

  const res = await deleteAccount(A);
  check("settled account -> 200", res.status === 200 && res.json?.message === "Account deleted", show(res));

  // The row is kept and scrubbed field by field.
  check("name -> 'Deleted user', email -> tombstone, UPI/password/bot links wiped, not a placeholder",
    userRow(A.id) === `${DELETED}|deleted-${A.id}@deleted.invalid|<null>|<null>|<null>|<null>|f`, userRow(A.id));
  check("personal transactions removed", num(`select count(*) from "PersonalTransaction" where "ownerId"=${q(A.id)}`) === 0);
  check("mobile sessions removed", num(`select count(*) from "MobileSession" where "userId"=${q(A.id)}`) === 0);
  check("device tokens and push tickets removed", num(`select count(*) from "DeviceToken" where "userId"=${q(A.id)}`) === 0 &&
    num(`select count(*) from "PushTicket" where id=${q(`acct-ticket-${RUN}`)}`) === 0);
  check("member of no group any more", num(`select count(*) from "GroupMember" where "userId"=${q(A.id)}`) === 0);

  // Groups: G4 (last real member) deleted with its guest; G2 promotes B (joined before C); G3 already had admin C.
  check("last-member group deleted, its guest and expenses with it", !groupExists(G4) && num(`select count(*) from "User" where id=${q(groupGuest)}`) === 0 &&
    num(`select count(*) from "Expense" where "groupId"=${q(G4)}`) === 0);
  check("earliest-joined real member promoted to ADMIN", sql(`select role from "GroupMember" where "groupId"=${q(G2)} and "userId"=${q(B.id)}`) === "ADMIN" &&
    sql(`select role from "GroupMember" where "groupId"=${q(G2)} and "userId"=${q(C.id)}`) === "MEMBER");
  check("...with a MEMBER_ROLE_UPDATED activity", activityRows(`"groupId"=${q(G2)} and type='MEMBER_ROLE_UPDATED' and metadata->>'memberId'=${q(B.id)} and metadata->>'role'='ADMIN'`) === 1);
  check("G3 already had another admin: no promotion row", activityRows(`"groupId"=${q(G3)} and type='MEMBER_ROLE_UPDATED' and "userId"=${q(A.id)} and metadata->>'memberId'=${q(C.id)} and message like 'Deleted user%'`) === 0);
  check("MEMBER_LEFT written in each group left", activityRows(`"userId"=${q(A.id)} and type='MEMBER_LEFT' and "groupId" in (${q(G2)},${q(G3)})`) === 2);
  check("new activity rows don't repeat the old name", activityRows(`"userId"=${q(A.id)} and type='MEMBER_LEFT' and message='Deleted user left the group'`) === 2 &&
    activityRows(`"groupId"=${q(G2)} and type='MEMBER_ROLE_UPDATED' and message like 'Deleted user made % admin'`) === 1 &&
    activityRows(`"userId"=${q(A.id)} and type='MEMBER_LEFT' and message like ${q(`%${ownerName}%`)}`) === 0);
  check("group history kept: G2's expenses and settlements stay", num(`select count(*) from "Expense" where "groupId"=${q(G2)}`) === 2 &&
    num(`select count(*) from "Settlement" where "groupId"=${q(G2)}`) === 2);

  // Individual payments: private ones go with their guest; ones shared with C stay.
  check("private individual expense and its guest removed", num(`select count(*) from "Expense" where id=${q(i3.json.id)}`) === 0 &&
    num(`select count(*) from "User" where id=${q(g1)}`) === 0);
  check("individual records shared with C stay, with their guest", num(`select count(*) from "Expense" where id in (${q(i1.json.id)},${q(i2.json.id)})`) === 2 &&
    num(`select count(*) from "Settlement" where id=${q(p6.json.id)}`) === 1 && num(`select count(*) from "User" where id=${q(g2)}`) === 1);
  check("personal feed rows without anyone else removed; ones naming C kept",
    activityRows(`"userId"=${q(A.id)} and "groupId" is null and metadata->'participantIds' ? ${q(C.id)}`) >= 1 &&
    activityRows(`"userId"=${q(A.id)} and "groupId" is null and not (coalesce(metadata->'participantIds','[]'::jsonb) ? ${q(C.id)}) and not (coalesce(metadata->'splitUserIds','[]'::jsonb) ? ${q(C.id)}) and coalesce(metadata->>'paidById','') <> ${q(C.id)} and coalesce(metadata->>'payerId','') <> ${q(C.id)} and coalesce(metadata->>'receiverId','') <> ${q(C.id)}`) === 0);

  // Others' balances are identical (computed through the API).
  const after = {
    bG2: await balanceView(B, G2), cG2: await balanceView(C, G2), cG3: await balanceView(C, G3),
    bList: await listView(B), cList: await listView(C), cSolo: await balanceView(C, "solo-transactions"),
  };
  for (const key of Object.keys(before)) {
    check(`others' balances unchanged: ${key}`, before[key] === after[key] && !before[key].startsWith("status"), `${before[key]} => ${after[key]}`);
  }
  const cFeedAfter = new Set(((await get(C, "/api/activities")).json ?? []).map((a) => a.id));
  check("C's activity feed keeps every row it had (individual payments included)", Array.isArray(cFeedBefore) && cFeedBefore.length > 0 &&
    cFeedBefore.every((a) => cFeedAfter.has(a.id)), `${cFeedBefore?.length} -> ${cFeedAfter.size}`);

  // Others see "Deleted user", never the old name; friends drop the account.
  const bDetail = (await get(B, `/api/groups/${G2}`)).json;
  const cSolo = (await get(C, "/api/groups/solo-transactions")).json;
  const names = [...namesOf(bDetail, A.id), ...namesOf(cSolo, A.id)];
  check("others see 'Deleted user' wherever the account is named", names.length > 0 && names.every((n) => n === DELETED), JSON.stringify(names));
  check("...and no copy of the old name or email in those payloads", !JSON.stringify([bDetail, cSolo]).includes(ownerName) && !JSON.stringify([bDetail, cSolo]).includes(A.email));
  const friends = (await get(C, "/api/friends")).json;
  check("deleted account is no longer in anyone's friends list", Array.isArray(friends) && !friends.some((f) => f.id === A.id), JSON.stringify(friends));

  // Sessions: every bearer and refresh token is dead; the cookie resolves to no user.
  check("old bearer -> 401 (GET /api/me)", (await get(A, "/api/me")).status === 401);
  check("old bearer -> 401 (GET /api/groups)", (await get(A, "/api/groups")).status === 401);
  check("the other install's bearer -> 401", (await call("/api/me", { bearer: second.json.accessToken })).status === 401);
  check("refresh tokens -> 401", (await post({}, "/api/mobile/auth/refresh", { refreshToken: A.refreshToken })).status === 401 &&
    (await call("/api/mobile/auth/refresh", { method: "POST", body: { refreshToken: second.json.refreshToken } })).status === 401);
  check("old cookie -> GET /api/me 404", (await call("/api/me", { cookie })).status === 404);
  await r.set(`tg:link:acct-${RUN}`, JSON.stringify({ chatId: `7${Date.now()}` }), { EX: 600 });
  const relink = await call("/api/telegram/link", { method: "POST", cookie, body: { token: `acct-${RUN}` } });
  check("old cookie can't link a bot to the anonymised row -> 401", relink.status === 401 && sql(`select coalesce("telegramChatId",'') from "User" where id=${q(A.id)}`) === "", show(relink));

  // Realtime.
  const groupEvent = (s, type, g) => s.has("update", (d) => d.type === type && d.groupId === g);
  check("B's stream gets MEMBER_LEFT for G2", await waitUntil(() => groupEvent(bStream, "MEMBER_LEFT", G2), 5000),
    bStream.frames.map((f) => `${f.event}:${f.data?.type ?? ""}`).join(","));
  check("B's stream gets MEMBER_ROLE_UPDATED for the promotion", await waitUntil(() => bStream.has("update", (d) => d.type === "MEMBER_ROLE_UPDATED" && d.groupId === G2), 5000));
  check("GROUP_DELETED published on the deleted group's channel and the user's", await waitUntil(() =>
    bus.got.some((e) => e.channel === `group:${G4}` && e.type === "GROUP_DELETED") &&
    bus.got.some((e) => e.channel === `user:${A.id}` && e.type === "GROUP_DELETED" && e.groupId === G4), 5000), JSON.stringify(bus.got.map((e) => `${e.channel}:${e.type}`)));
  check("MEMBER_LEFT published on G3's channel too", bus.got.some((e) => e.channel === `group:${G3}` && e.type === "MEMBER_LEFT"));
  check("profile fan-out: MEMBER_UPDATED on G2", await waitUntil(() => bus.got.some((e) => e.channel === `group:${G2}` && e.type === "MEMBER_UPDATED"), 5000));
  check("A's bearer stream ends with reauth", await waitUntil(() => aStream.has("reauth") && aStream.closedAt !== null, CLOSE_BUDGET),
    aStream.frames.map((f) => f.event).join(","));
  check("A's cookie stream ends with reauth 'gone'", await waitUntil(() => aCookieStream.has("reauth", (d) => d.reason === "gone") && aCookieStream.closedAt !== null, CLOSE_BUDGET),
    aCookieStream.frames.map((f) => `${f.event}:${f.data?.reason ?? ""}`).join(","));
  bStream.close(); aStream.close(); aCookieStream.close();
  await bus.close();

  // Redis: personal entries gone, B's untouched.
  const left = [];
  for (const key of personalKeys) if (await r.exists(key)) left.push(key);
  check("personal Redis entries cleared (caches, rate limits, idempotency, bot drafts)", left.length === 0, left.join(","));
  check("another user's idempotency entry untouched", (await r.exists(`idem:v1:${B.id}:POST:/api/expenses:abc`)) === 1);

  // Nobody can reach the account any more.
  const tomb = `deleted-${A.id}@deleted.invalid`;
  check("user lookup by the tombstone email -> 404", (await get(B, `/api/users/find?email=${encodeURIComponent(tomb)}`)).status === 404);
  check("user lookup by the old email -> 404", (await get(B, `/api/users/find?email=${encodeURIComponent(A.email)}`)).status === 404);
  const addTomb = await post(B, `/api/groups/${G2}/members`, { emails: [tomb] });
  check("add-by-email of the tombstone -> 404", addTomb.status === 404 && !isMember(G2, A.id), show(addTomb));
  check("dev login with the tombstone email -> 401", (await devLogin(tomb)).status === 401);

  // Nothing new or changed may name the account: its balances stay at zero.
  const newSolo = await soloExpense(C, 10, C.id, [{ userId: A.id, amount: 10 }]);
  check("new individual expense with the deleted account -> 400", newSolo.status === 400 && newSolo.json?.message === GONE, show(newSolo));
  const newSettle = await settle(C, null, 5, A.id, C.id);
  check("new individual payment with the deleted account -> 400", newSettle.status === 400 && newSettle.json?.message === GONE, show(newSettle));
  const delShared = await del(C, `/api/expenses/${i1.json.id}`);
  check("deleting an old individual expense with it -> 409 PARTICIPANT_DELETED", delShared.status === 409 && delShared.json?.code === "PARTICIPANT_DELETED" && delShared.json?.message === PARTICIPANT_DELETED, show(delShared));
  const editShared = await call(`/api/expenses/${i1.json.id}`, { method: "PUT", bearer: C.token, body: { amount: 50, description: "edit", splits: [{ userId: C.id, amount: 25 }, { userId: g2, amount: 25 }] } });
  check("editing it (even dropping the account) -> refused", editShared.status === 409 || editShared.status === 400, show(editShared));
  const undo = await del(C, `/api/settlements/${p6.json.id}`);
  check("undoing an old payment with it -> 409 PARTICIPANT_DELETED", undo.status === 409 && undo.json?.code === "PARTICIPANT_DELETED", show(undo));
  check("...C's individual balances still unchanged", (await balanceView(C, "solo-transactions")) === before.cSolo);

  // Signing in again with the same email starts a fresh, empty account.
  const again = await devLogin(A.email);
  const fresh = { token: again.json?.accessToken };
  const me = await get(fresh, "/api/me");
  check("re-sign-in with the same email -> a new account", again.status === 200 && again.json?.user?.id !== A.id && me.json?.email === A.email, show(again));
  const freshGroups = await get(fresh, "/api/groups");
  const freshPersonal = await get(fresh, "/api/personal/transactions");
  const freshFriends = await get(fresh, "/api/friends");
  check("...which is empty: no UPI ID, groups, individual payments, transactions or friends",
    me.json?.upiId === null && me.json?.name !== ownerName && Array.isArray(freshGroups.json) && freshGroups.json.length === 0 &&
    JSON.stringify(freshPersonal.json ?? {}).indexOf(`acct-pt2-${RUN}`) === -1 && Array.isArray(freshFriends.json) && freshFriends.json.length === 0,
    `${show(me)} ${show(freshGroups)} ${show(freshFriends)}`);
  check("...and the old row stays anonymised", userRow(A.id).startsWith(`${DELETED}|deleted-${A.id}@deleted.invalid|`));
}

async function scenarioFinal(state) {
  const { res, A, G1, G4, G5 } = state;
  check("main scenario: final delete -> 200", res.status === 200, show(res));
  check("...G4 (only A) deleted, A out of G1, G5 history kept", !groupExists(G4) && !isMember(G1, A.id) &&
    num(`select count(*) from "Expense" where "groupId"=${q(G5)}`) === 1);
}

async function parallelDelete() {
  for (let round = 0; round < 3; round++) {
    const A = await user("par");
    const B = await user("parb");
    const g = await createGroup(A, `acct-par-${RUN}-${round}`);
    await addMembers(A, g, [B]);
    const cookie = await webCookie(A);
    const results = await Promise.all([
      deleteAccount(A),
      deleteAccount(A),
      call("/api/me", { method: "DELETE", cookie, body: { confirm: true } }),
    ]);
    const statuses = results.map((r) => r.status);
    const ok = statuses.filter((s) => s === 200).length === 1 && statuses.every((s) => [200, 401, 404].includes(s));
    check(`parallel triple delete #${round + 1}: one 200, the rest 401/404, never a 500`, ok, statuses.join(","));
    check(`...one MEMBER_LEFT row, fully scrubbed row, B promoted`,
      num(`select count(*) from "Activity" where "userId"=${q(A.id)} and type='MEMBER_LEFT'`) === 1 &&
      userRow(A.id).startsWith(`${DELETED}|deleted-${A.id}@deleted.invalid|<null>|<null>|<null>|<null>|f`) &&
      sql(`select role from "GroupMember" where "groupId"=${q(g)} and "userId"=${q(B.id)}`) === "ADMIN");
  }
}

// A racing write that names the account must either land first (and block the delete) or be refused.
async function races() {
  const rounds = Number(process.env.E2E_ACCOUNT_RACE_ROUNDS) || 12;
  let solo = 0, group = 0, consistent = 0, both200 = 0;
  const detail = [];
  const outcomes = {};
  for (let round = 0; round < rounds; round++) {
    const A = await user("race");
    const B = await user("raceb");
    const asGroup = round % 2 === 1;
    let g = null;
    if (asGroup) {
      g = await createGroup(B, `acct-race-${RUN}-${round}`);
      await addMembers(B, g, [A]);
    }
    const write = () => (asGroup
      ? groupExpense(B, g, 10, B.id, [{ userId: A.id, amount: 10 }])
      : soloExpense(B, 10, B.id, [{ userId: A.id, amount: 10 }]));
    // The delete does more work than the write, so the write's head start sweeps across the
    // whole window: some rounds the write lands first, some the delete, some they overlap.
    const headStart = (round * 13) % 150;
    const [d, e] = await Promise.all([deleteAccount(A), sleep(headStart).then(write)]);
    if (asGroup) group++; else solo++;
    const rows = num(`select count(*) from "ExpenseSplit" where "userId"=${q(A.id)}`);
    const deleted = userRow(A.id).startsWith(DELETED);
    const fine =
      (d.status === 200 && e.status !== 201 && rows === 0 && deleted) ||
      (d.status === 409 && e.status === 201 && rows === 1 && !deleted);
    if (d.status === 200 && e.status === 201) both200++;
    outcomes[`${d.status}/${e.status}`] = (outcomes[`${d.status}/${e.status}`] ?? 0) + 1;
    if (fine) consistent++;
    else detail.push(`${asGroup ? "group" : "solo"}#${round}: delete ${d.status} expense ${e.status} rows ${rows} deleted ${deleted}`);
  }
  check(`expense-create vs delete races (${solo} solo, ${group} group): end state always consistent`, consistent === rounds,
    `delete/expense: ${JSON.stringify(outcomes)}${detail.length ? ` ${detail.join(" | ")}` : ""}`);
  check("...never both a 200 delete and a created expense", both200 === 0);
}

// A deletion that commits while a write is between its unlocked checks and its insert: psql holds
// the user's row the way the deletion does, then anonymises it. The write must wait and refuse.
async function lockedPath() {
  const HOLD_S = 2;
  const attempts = [
    ["individual expense", async (A, B) => soloExpense(B, 10, B.id, [{ userId: A.id, amount: 10 }]), (r) => r.status === 400 && r.json?.message === GONE],
    ["individual payment", async (A, B) => settle(B, null, 10, B.id, A.id), (r) => r.status === 400 && r.json?.message === GONE],
    ["add to a group by email", async (A, B, g) => post(B, `/api/groups/${g}/members`, { emails: [A.email] }), (r) => r.status === 404 && r.json?.message === "This person hasn't signed up yet"],
  ];
  for (const [label, write, refused] of attempts) {
    const A = await user("lock");
    const B = await user("lockb");
    const g = await createGroup(B, `acct-lock-${RUN}`);
    const holder = spawn("psql", ["-h", "localhost", "-p", process.env.E2E_PG_PORT ?? "55432", "-U", "postgres", "-d", "splitkaro_test", "-c",
      `begin; select id from "User" where id = ${q(A.id)} for update; select pg_sleep(${HOLD_S}); update "User" set email = ${q(`deleted-${A.id}@deleted.invalid`)}, name = 'Deleted user' where id = ${q(A.id)}; commit;`],
    { stdio: "ignore" });
    const exited = new Promise((resolve) => holder.on("exit", resolve));
    await sleep(700);
    const started = Date.now();
    const res = await write(A, B, g);
    const waited = Date.now() - started;
    await exited;
    const named = num(`select (select count(*) from "ExpenseSplit" where "userId"=${q(A.id)}) + (select count(*) from "Settlement" where "payerId"=${q(A.id)} or "receiverId"=${q(A.id)}) + (select count(*) from "GroupMember" where "userId"=${q(A.id)})`);
    check(`${label} racing a committed deletion waits for it, then is refused`, refused(res) && named === 0 && waited > 500, `${show(res)} rows=${named} waited=${waited}ms`);
  }
}

// The psql holder takes the user's row the way the deletion does, then anonymises it and commits.
function holdThenAnonymise(id, holdS = 2) {
  const holder = spawn("psql", ["-h", "localhost", "-p", process.env.E2E_PG_PORT ?? "55432", "-U", "postgres", "-d", "splitkaro_test", "-c",
    `begin; select id from "User" where id = ${q(id)} for update; select pg_sleep(${holdS}); update "User" set email = ${q(`deleted-${id}@deleted.invalid`)}, name = 'Deleted user', "upiId" = null where id = ${q(id)}; commit;`],
  { stdio: "ignore" });
  return new Promise((resolve) => holder.on("exit", resolve));
}

// The user's own writes that looked the row up before the deletion committed must not land on it.
async function ownWritesLockedPath() {
  const realName = `Real Name ${RUN}`;
  const realUpi = `real${RUN}@okbank`;
  const attempts = [
    ["profile update (PUT /api/me)", (A) => call("/api/me", { method: "PUT", bearer: A.token, body: { name: realName, upiId: realUpi } }),
      (A) => userRow(A.id).startsWith(`${DELETED}|deleted-${A.id}@deleted.invalid|<null>|`) && !userRow(A.id).includes(realName)],
    ["new group (POST /api/groups)", (A) => post(A, "/api/groups", { name: `acct-own-${RUN}` }),
      (A) => num(`select count(*) from "GroupMember" where "userId"=${q(A.id)}`) === 0 && num(`select count(*) from "Group" where "createdById"=${q(A.id)}`) === 0],
    ["personal transaction", (A) => post(A, "/api/personal/transactions", { amount: 10, description: `acct-own-${RUN}`, type: "EXPENSE" }),
      (A) => num(`select count(*) from "PersonalTransaction" where "ownerId"=${q(A.id)}`) === 0],
    ["personal transaction batch", (A) => post(A, "/api/personal/transactions/batch", { expenses: [{ amount: 1, description: "a" }, { amount: 2, description: "b" }] }),
      (A) => num(`select count(*) from "PersonalTransaction" where "ownerId"=${q(A.id)}`) === 0],
    ["individual-payment guest (POST /api/solo/guests)", (A) => post(A, "/api/solo/guests", { name: "Late Guest" }),
      (A) => num(`select count(*) from "User" where "placeholderOwnerId"=${q(A.id)}`) === 0],
    ["app sign-in (new mobile session)", (A) => devLogin(A.email),
      (A, before) => num(`select count(*) from "MobileSession" where "userId"=${q(A.id)}`) === before],
  ];
  for (const [label, write, clean] of attempts) {
    const A = await user("own", { name: `Own ${RUN}`, upiId: `own${RUN}@okbank` });
    const sessionsBefore = num(`select count(*) from "MobileSession" where "userId"=${q(A.id)}`);
    const exited = holdThenAnonymise(A.id);
    await sleep(700);
    const started = Date.now();
    const res = await write(A);
    const waited = Date.now() - started;
    await exited;
    check(`${label} racing a committed deletion waits, then is refused and writes nothing`,
      [401, 404].includes(res.status) && waited > 500 && clean(A, sessionsBefore), `${show(res)} waited=${waited}ms row=${userRow(A.id).split("|")[0]}`);
  }
}

// PUT /api/me and POST /api/groups racing the real deletion: never a tombstone with a real name or
// UPI ID, never a tombstone member of a group.
async function ownWritesRaces() {
  const rounds = Number(process.env.E2E_ACCOUNT_RACE_ROUNDS) || 12;
  const bad = [];
  const outcomes = {};
  let deletedRounds = 0;
  for (let round = 0; round < rounds; round++) {
    const realName = `Racer ${RUN} ${round}`;
    const A = await user("ownrace", { name: realName, upiId: `racer${round}${RUN}@okbank` });
    const B = await user("ownraceb");
    const g = await createGroup(A, `acct-ownrace-${RUN}-${round}`);
    await addMembers(A, g, [B]);
    const headStart = (round * 11) % 120;
    const [d, p, c] = await Promise.all([
      deleteAccount(A),
      sleep(headStart).then(() => call("/api/me", { method: "PUT", bearer: A.token, body: { name: `${realName} new`, upiId: `racer${round}new${RUN}@okbank` } })),
      sleep(120 - headStart).then(() => post(A, "/api/groups", { name: `acct-ownrace-new-${RUN}-${round}` })),
    ]);
    outcomes[`${d.status}/${p.status}/${c.status}`] = (outcomes[`${d.status}/${p.status}/${c.status}`] ?? 0) + 1;
    const row = userRow(A.id);
    const tomb = row.startsWith(`${DELETED}|deleted-${A.id}@deleted.invalid|<null>|`);
    const memberships = num(`select count(*) from "GroupMember" where "userId"=${q(A.id)}`);
    if (d.status === 200) deletedRounds++;
    const fine = d.status === 200
      ? tomb && memberships === 0 && !row.includes(realName)
      : !row.startsWith(DELETED) && d.status !== 500;
    if (!fine || p.status === 500 || c.status === 500) bad.push(`#${round}: delete ${d.status} put ${p.status} group ${c.status} member-of ${memberships} row ${row.split("|").slice(0, 3).join("|").replace(A.id, "<id>")}`);
  }
  check(`own profile/group writes vs delete races (${rounds} rounds, ${deletedRounds} deleted): no real name/UPI on a tombstone, no tombstone member, no 500`,
    bad.length === 0 && deletedRounds > 0, `delete/put/group: ${JSON.stringify(outcomes)}${bad.length ? ` ${bad.join(" | ")}` : ""}`);
}

// Legacy rows: one address with a lowercase row and a mixed-case one is one person.
async function legacyDuplicates() {
  const A = await user("dup", { name: `Dup Main ${RUN}`, upiId: `dup${RUN}@okbank` });
  const B = await user("dupb");
  const C = await user("dupc");
  const legacyEmail = A.email.replace(/^sec/, "Sec").replace("@splitkaro.test", "@SplitKaro.TEST");
  const L = { id: randomUUID(), email: legacyEmail, tag: "dup-legacy" };
  sql(`insert into "User" (id, name, email, "upiId", "createdAt", "updatedAt") values (${q(L.id)}, ${q(`Dup Legacy ${RUN}`)}, ${q(legacyEmail)}, ${q(`legacy${RUN}@okbank`)}, now(), now())`);
  // An unrelated account whose address differs only where the other has a LIKE wildcard.
  const W = await user("dup_w");
  const decoyLogin = await devLogin(W.email.replace("_", "a"));
  const decoy = { id: decoyLogin.json?.user?.id };
  // GL: B's group, L its admin and owing B 30. GB: A's group with C, where L is a member too.
  const GL = await createGroup(B, `acct-dup-gl-${RUN}`);
  sql(`insert into "GroupMember" (id, role, "groupId", "userId", "createdAt") values (${q(randomUUID())}, 'ADMIN', ${q(GL)}, ${q(L.id)}, now())`);
  sql(`update "GroupMember" set role='MEMBER' where "groupId"=${q(GL)} and "userId"=${q(B.id)}`);
  const owe = await groupExpense(B, GL, 30, B.id, [{ userId: L.id, amount: 30 }]);
  const GB = await createGroup(A, `acct-dup-gb-${RUN}`);
  await addMembers(A, GB, [C]);
  sql(`insert into "GroupMember" (id, role, "groupId", "userId", "createdAt") values (${q(randomUUID())}, 'MEMBER', ${q(GB)}, ${q(L.id)}, now())`);
  sql(`insert into "PersonalTransaction" (id, description, amount, "transactionDate", "createdAt", "updatedAt", "ownerId") values (${q(randomUUID())}, 'legacy pt', 5, now(), now(), now(), ${q(L.id)})`);
  check("legacy duplicate setup", owe.status === 201 && decoyLogin.status === 200 && decoy.id !== W.id, `${owe.status} ${decoyLogin.status}`);

  const legacyCheck = await checkDeletion(A);
  let res = await deleteAccount(A);
  check("deletion check counts the legacy mixed-case row: allowed:false naming its group, same as the 409",
    sameAsRefusal(legacyCheck, res) && legacyCheck.json.groups.length === 1 && legacyCheck.json.groups[0].id === GL, `${show(legacyCheck)} / ${show(res)}`);
  check("a balance on the legacy mixed-case row blocks -> 409 ACCOUNT_UNSETTLED naming its group",
    res.status === 409 && res.json?.code === "ACCOUNT_UNSETTLED" && res.json?.groups?.length === 1 && res.json.groups[0].id === GL && res.json.groups[0].isMember === true, show(res));
  check("...neither row changed", userRow(A.id).startsWith(`Dup Main ${RUN}|${A.email}|`) && userRow(L.id).startsWith(`Dup Legacy ${RUN}|${legacyEmail}|`));

  const paid = await settle(B, GL, 30, L.id, B.id);
  res = await deleteAccount(A);
  check("settled on both rows -> 200", paid.status === 201 && res.status === 200, `${show(paid)} ${show(res)}`);
  check("...both rows anonymised (name, tombstone, UPI)", userRow(A.id).startsWith(`${DELETED}|deleted-${A.id}@deleted.invalid|<null>|`) &&
    userRow(L.id).startsWith(`${DELETED}|deleted-${L.id}@deleted.invalid|<null>|`), `${userRow(L.id).split("|")[0]}`);
  check("...neither is a member anywhere; GL's admin passed to B; C kept GB as admin",
    num(`select count(*) from "GroupMember" where "userId" in (${q(A.id)},${q(L.id)})`) === 0 &&
    sql(`select role from "GroupMember" where "groupId"=${q(GL)} and "userId"=${q(B.id)}`) === "ADMIN" &&
    sql(`select role from "GroupMember" where "groupId"=${q(GB)} and "userId"=${q(C.id)}`) === "ADMIN");
  check("...the legacy row's personal transactions are gone", num(`select count(*) from "PersonalTransaction" where "ownerId"=${q(L.id)}`) === 0);
  const legacyCookie = await webCookie(L);
  check("...an old cookie of the legacy row resolves to no user", (await call("/api/me", { cookie: legacyCookie })).status === 404);
  const again = await devLogin(legacyEmail);
  const fresh = { token: again.json?.accessToken };
  const freshGroups = await get(fresh, "/api/groups");
  check("...signing in again (any letter case) starts a new, empty account", again.status === 200 && ![A.id, L.id].includes(again.json?.user?.id) &&
    Array.isArray(freshGroups.json) && freshGroups.json.length === 0, `${again.status} ${show(freshGroups)}`);

  // emailMatches escapes LIKE wildcards: deleting the "_" address must not take the look-alike with it.
  const wDel = await deleteAccount(W);
  check("an address with '_' deletes only itself, not a look-alike", wDel.status === 200 && !userRow(decoy.id).startsWith(DELETED), show(wDel));
}

// Old activity rows that kept the deleted user's address lose it, in any letter case.
async function emailScrub() {
  const A = await user("scrub");
  const B = await user("scrubb");
  const G = await createGroup(B, `acct-scrub-${RUN}`);
  await addMembers(B, G, [A]);
  const elsewhere = await createGroup(B, `acct-scrub-other-${RUN}`);
  const longer = `jim${A.email}`;
  const rows = {
    message: randomUUID(), metadata: randomUUID(), single: randomUUID(), other: randomUUID(), longer: randomUUID(),
  };
  const insert = (id, groupId, message, metadata) =>
    sql(`insert into "Activity" (id, type, message, metadata, "createdAt", "userId", "groupId") values (${q(id)}, 'MEMBER_ADDED', ${q(message)}, ${metadata === null ? "null" : `${q(JSON.stringify(metadata))}::jsonb`}, now(), ${q(B.id)}, ${q(groupId)})`);
  insert(rows.message, G, `${B.email} added ${A.email.toUpperCase()}`, null);
  insert(rows.metadata, G, "Someone added 2 people", { addedUserEmails: [A.email, B.email] });
  insert(rows.single, elsewhere, `${B.email} added someone`, { addedUserEmail: A.email.replace(/^sec/, "SEC") });
  insert(rows.other, elsewhere, `${B.email} added ${B.email}`, { addedUserEmails: [B.email] });
  insert(rows.longer, elsewhere, `${B.email} added ${longer}`, { addedUserEmail: longer });
  const res = await deleteAccount(A);
  check("scrub scenario delete -> 200", res.status === 200, show(res));
  const text = (id) => sql(`select message || ' ' || coalesce(metadata::text, '') from "Activity" where id=${q(id)}`);
  const lowerHas = (id, s) => text(id).toLowerCase().includes(s.toLowerCase());
  check("the address is gone from message text (any case)", !lowerHas(rows.message, A.email) && text(rows.message).startsWith(`${B.email} added ${DELETED}`), text(rows.message));
  check("...and from metadata arrays, keeping the count and the other address",
    !lowerHas(rows.metadata, A.email) && sql(`select jsonb_array_length(metadata->'addedUserEmails') from "Activity" where id=${q(rows.metadata)}`) === "2" &&
    lowerHas(rows.metadata, B.email), text(rows.metadata));
  check("...and from a single-address field in a group the user never joined", !lowerHas(rows.single, A.email), text(rows.single));
  check("rows without the address, and a longer address containing it, are untouched",
    text(rows.other) === `${B.email} added ${B.email} {"addedUserEmails": ["${B.email}"]}` && text(rows.longer).includes(longer), `${text(rows.other)} / ${text(rows.longer)}`);
  check("no activity row anywhere still holds the address", num(`select count(*) from "Activity" where id <> ${q(rows.longer)} and (strpos(lower(message), ${q(A.email)}) > 0 or strpos(lower(coalesce(metadata::text, '')), ${q(A.email)}) > 0)`) === 0);
}

// The check has its own bucket (30 per 10 minutes), apart from the DELETE's.
async function checkRateLimit() {
  const A = await user("chkrl");
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push((await checkDeletion(A)).status);
  check("deletion check: 30 per 10 minutes, the 31st -> 429", statuses.slice(0, 30).every((s) => s === 200) && statuses[30] === 429, statuses.join(","));
  const limited = await checkDeletion(A);
  check("...429 body is {message}", limited.status === 429 && typeof limited.json?.message === "string" && Object.keys(limited.json).length === 1, show(limited));
  const ttl = await (await redis()).ttl(`ratelimit:account-check:${A.id}`);
  check("...the window is 10 minutes", ttl > 540 && ttl <= 600, String(ttl));
  const res = await deleteAccount(A);
  check("...DELETE /api/me keeps its own budget -> 200", res.status === 200, show(res));
  check("...and the deletion clears the check's counter", (await (await redis()).exists(`ratelimit:account-check:${A.id}`)) === 0);
}

export default async function run() {
  await authAndBody();
  await checkRateLimit();
  const state = await fullScenario();
  await scenarioFinal(state);
  await deletionEffects();
  await parallelDelete();
  await lockedPath();
  await races();
  await ownWritesLockedPath();
  await ownWritesRaces();
  await legacyDuplicates();
  await emailScrub();
}

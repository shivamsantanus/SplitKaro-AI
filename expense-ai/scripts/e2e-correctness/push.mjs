// Phase 9: push-token registration, push delivery and receipt pruning, plus the GROUP_CREATED stream event.
// Expo's API is replaced by a local mock: start the server with EXPO_PUSH_API_URL=http://127.0.0.1:<port>
// (E2E_EXPO_MOCK_PORT, default 3199), PUSH_RECEIPT_DELAY_MS=0 and PUSH_RECEIPT_INTERVAL_S=1. These overrides work only off production
// with a local DATABASE_URL, so nothing here can reach Expo.
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { BASE, RUN, call, check, makeUser, createGroup, addMembers, sql, q, webCookie } from "../e2e-security/lib.mjs";

const require = createRequire(process.cwd() + "/package.json");
const { encode } = require("next-auth/jwt");

const MOCK_PORT = Number(process.env.E2E_EXPO_MOCK_PORT ?? 3199);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Tokens containing "dead" fail at send time; "late" ones fail in their receipt.
const mock = { sends: [], receiptQueries: [], ticketToken: new Map(), mode: "ok" };

function startMock() {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      let body = null;
      try { body = JSON.parse(raw); } catch {}
      if (mock.mode === "500") { res.writeHead(500); res.end("boom"); return; }
      if (mock.mode === "hang") { await sleep(12000); res.writeHead(504); res.end(); return; }
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/push/send" && Array.isArray(body)) {
        const data = body.map((message) => {
          mock.sends.push({ ...message, at: Date.now(), authorization: req.headers.authorization ?? null });
          if (String(message.to).includes("dead")) {
            return { status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } };
          }
          const id = randomUUID();
          mock.ticketToken.set(id, message.to);
          return { status: "ok", id };
        });
        res.end(JSON.stringify({ data }));
      } else if (req.url === "/push/getReceipts" && Array.isArray(body?.ids)) {
        mock.receiptQueries.push(body.ids);
        const data = {};
        for (const id of body.ids) {
          const token = mock.ticketToken.get(id);
          if (!token) continue;
          data[id] = token.includes("late")
            ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } }
            : { status: "ok" };
        }
        res.end(JSON.stringify({ data }));
      } else {
        res.end(JSON.stringify({ errors: [{ code: "VALIDATION_ERROR" }] }));
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(MOCK_PORT, "127.0.0.1", () => resolve(server));
  });
}

const pushToken = (label) => `ExponentPushToken[${label}${RUN}${randomUUID().slice(0, 8)}]`;
const register = (user, body) => call("/api/mobile/push-token", { method: "PUT", bearer: user.token, body });
const unregister = (user, body) => call("/api/mobile/push-token", { method: "DELETE", bearer: user.token, body });
const rowFor = (token) => sql(`select "userId" || '|' || locale || '|' || platform from "DeviceToken" where token = ${q(token)}`);
const tokenCount = (userId) => Number(sql(`select count(*) from "DeviceToken" where "userId" = ${q(userId)}`));

async function sessionOf(user) {
  return sql(`select id from "MobileSession" where "userId" = ${q(user.id)} order by "createdAt" desc limit 1`);
}

// Waits for sends to settle (they run after the response), then returns the ones made since `since`.
async function sendsSince(since, settleMs = 2500) {
  await sleep(settleMs);
  return mock.sends.filter((s) => s.at >= since);
}
const toToken = (sends, token) => sends.filter((s) => s.to === token);

async function registrationChecks() {
  const A = await makeUser("push-reg-1");
  const B = await makeUser("push-reg-2");
  const tA = pushToken("regA");

  check("PUT push-token without auth -> 401",
    (await call("/api/mobile/push-token", { method: "PUT", body: { token: tA, platform: "android", locale: "en" } })).status === 401);
  const cookieRes = await call("/api/mobile/push-token", {
    method: "PUT", cookie: await webCookie(A), body: { token: tA, platform: "android", locale: "en" },
  });
  check("PUT push-token with a web cookie -> 403 (needs a mobile session)", cookieRes.status === 403, `status=${cookieRes.status}`);
  const noSid = await encode({
    secret: process.env.NEXTAUTH_SECRET, salt: "splitkaro.mobile-access-token", maxAge: 60,
    token: { sub: A.id, id: A.id, email: A.email, name: A.tag, provider: "dev" },
  });
  const noSidRes = await call("/api/mobile/push-token", { method: "PUT", bearer: noSid, body: { token: tA, platform: "android", locale: "en" } });
  check("PUT push-token with a bearer token without sid -> 403", noSidRes.status === 403, `status=${noSidRes.status}`);

  const bad = [
    ["non-object body", { rawBody: "[1]" }, "Invalid request body"],
    ["missing token", { body: { platform: "android", locale: "en" } }, "Invalid push token"],
    ["FCM-style token", { body: { token: "fcm:abc", platform: "android", locale: "en" } }, "Invalid push token"],
    ["token with spaces", { body: { token: "ExponentPushToken[a b]", platform: "android", locale: "en" } }, "Invalid push token"],
    ["huge token", { body: { token: `ExponentPushToken[${"a".repeat(300)}]`, platform: "android", locale: "en" } }, "Invalid push token"],
    ["bad platform", { body: { token: tA, platform: "web", locale: "en" } }, "Invalid platform"],
    ["bad locale", { body: { token: tA, platform: "android", locale: "fr" } }, "Invalid language"],
    ["numeric locale", { body: { token: tA, platform: "android", locale: 1 } }, "Invalid language"],
  ];
  for (const [label, opts, message] of bad) {
    const res = await call("/api/mobile/push-token", { method: "PUT", bearer: A.token, ...opts });
    check(`PUT push-token, ${label} -> 400 ${message}`, res.status === 400 && res.json?.message === message,
      `status=${res.status} message=${res.json?.message}`);
  }
  check("no DeviceToken row after the refused calls", tokenCount(A.id) === 0);

  const ok = await register(A, { token: tA, platform: "android", locale: "hi" });
  const sid = await sessionOf(A);
  check("PUT valid -> 200 {ok:true}, row has user, locale, platform and this session",
    ok.status === 200 && ok.json?.ok === true && rowFor(tA) === `${A.id}|hi|android` &&
      sql(`select "mobileSessionId" from "DeviceToken" where token = ${q(tA)}`) === sid,
    `status=${ok.status} row=${rowFor(tA)}`);
  const again = await register(A, { token: tA, platform: "android", locale: "or" });
  check("PUT again is idempotent and updates the language (1 row, locale or)",
    again.status === 200 && tokenCount(A.id) === 1 && rowFor(tA) === `${A.id}|or|android`);

  const tA2 = pushToken("regA2");
  await register(A, { token: tA2, platform: "android", locale: "en" });
  check("a new token from the same session replaces the old row", tokenCount(A.id) === 1 && rowFor(tA) === "" && rowFor(tA2) !== "");

  const parallel = await Promise.all([1, 2, 3, 4].map(() => register(A, { token: tA2, platform: "android", locale: "en" })));
  check("4 parallel registrations of the same token -> all 200, still 1 row",
    parallel.every((r) => r.status === 200) && tokenCount(A.id) === 1, `statuses=${parallel.map((r) => r.status).join(",")}`);

  await register(B, { token: tA2, platform: "android", locale: "en" });
  check("the same token registered by another user (account switch on the phone) moves to that user",
    tokenCount(A.id) === 0 && rowFor(tA2) === `${B.id}|en|android`);

  const other = await unregister(A, { token: tA2 });
  check("DELETE someone else's token -> 204 but their row stays", other.status === 204 && rowFor(tA2) !== "");
  const own = await unregister(B, { token: tA2 });
  check("DELETE own token -> 204, row gone", own.status === 204 && rowFor(tA2) === "");
  const tB = pushToken("regB");
  await register(B, { token: tB, platform: "ios", locale: "en" });
  const noBody = await unregister(B);
  check("DELETE with no body removes this session's token", noBody.status === 204 && rowFor(tB) === "");
  check("DELETE without auth -> 401", (await call("/api/mobile/push-token", { method: "DELETE" })).status === 401);

  const tLogout = pushToken("logout");
  await register(B, { token: tLogout, platform: "android", locale: "en" });
  const logout = await call("/api/mobile/auth/logout", { method: "POST", body: { refreshToken: B.refreshToken } });
  check("logout deletes the session's token (cascade)", logout.status === 204 && rowFor(tLogout) === "", `status=${logout.status}`);
  const afterLogout = await register(B, { token: tLogout, platform: "android", locale: "en" });
  check("the still-unexpired access token can't register after logout -> 401", afterLogout.status === 401 && rowFor(tLogout) === "",
    `status=${afterLogout.status}`);

  const C = await makeUser("push-reg-3");
  const tC = pushToken("all");
  await register(C, { token: tC, platform: "android", locale: "en" });
  const all = await call("/api/mobile/auth/sessions", { method: "DELETE", bearer: C.token });
  check("sign out of all devices deletes the user's tokens", all.status === 200 && tokenCount(C.id) === 0);

  // A 2nd install of the same user keeps its own token: one row per session.
  const D1 = await makeUser("push-reg-4");
  const loginAgain = await call("/api/mobile/auth/dev", {
    method: "POST", body: { email: D1.email, password: process.env.DEV_LOGIN_PASSWORD ?? "password" },
    headers: { "X-Forwarded-For": `e2e-push-${RUN}-2nd` },
  });
  const D2 = { ...D1, token: loginAgain.json?.accessToken };
  await register(D1, { token: pushToken("d1"), platform: "android", locale: "en" });
  await register(D2, { token: pushToken("d2"), platform: "android", locale: "hi" });
  check("two installs of one user keep two tokens", tokenCount(D1.id) === 2);
}

async function deliveryChecks() {
  const A = await makeUser("push-a", { name: `Aarav ${RUN}`, upiId: `aarav${RUN}@okaxis` });
  const B = await makeUser("push-b", { name: `Bina ${RUN}` });
  const C = await makeUser("push-c", { name: `Chirag ${RUN}` });
  const D = await makeUser("push-d", { name: `Dev ${RUN}` });
  const tokens = { A: pushToken("A"), B: pushToken("B"), C: pushToken("C"), D: pushToken("D") };
  await register(A, { token: tokens.A, platform: "android", locale: "en" });
  await register(B, { token: tokens.B, platform: "android", locale: "hi" });
  await register(C, { token: tokens.C, platform: "android", locale: "en" });
  await register(D, { token: tokens.D, platform: "android", locale: "or" });
  const groupName = `Goa ${RUN}`;
  const g = await createGroup(A, groupName);
  await addMembers(A, g, [B, C]);
  await sleep(2500);

  let t = Date.now();
  const add = await call("/api/expenses", {
    method: "POST", bearer: A.token,
    body: { groupId: g, amount: 1200, description: "Dinner", paidById: A.id, splits: [{ userId: A.id, amount: 600 }, { userId: B.id, amount: 600 }] },
  });
  let sends = await sendsSince(t);
  const toB = toToken(sends, tokens.B)[0];
  check("expense added: exactly 1 push, to B (involved), none to the actor A or uninvolved C",
    add.status === 201 && sends.length === 1 && !!toB, `status=${add.status} sends=${sends.map((s) => s.to).join(",")}`);
  check("expense added: in B's language (hi), with actor, description and lakh-formatted amount",
    toB?.body === `Aarav ${RUN} ने Dinner जोड़ा, ₹1,200`, `body=${toB?.body}`);
  check("expense added: title is the group name; tap opens /group/<id>; Android channel 'activity'; high priority",
    toB?.title === groupName && toB?.data?.path === `/group/${g}` && toB?.channelId === "activity" && toB?.priority === "high",
    JSON.stringify({ title: toB?.title, data: toB?.data, channelId: toB?.channelId }));
  check("expense added: no email, UPI id or user id in the text, and data carries only the path",
    !!toB && !`${toB.title} ${toB.body}`.match(/@|okaxis|[0-9a-f]{8}-[0-9a-f]{4}-/i) &&
      Object.keys(toB.data ?? {}).join() === "path" && !JSON.stringify(toB).match(/@splitkaro\.test|okaxis/i));
  check("no Authorization header sent when EXPO_ACCESS_TOKEN is unset", toB?.authorization === null);

  t = Date.now();
  await call(`/api/expenses/${add.json.id}`, {
    method: "PUT", bearer: A.token,
    body: { amount: 900, description: "Dinner", paidById: A.id, splits: [{ userId: A.id, amount: 450 }, { userId: C.id, amount: 450 }] },
  });
  sends = await sendsSince(t);
  check("expense edited: B (removed from the split) and C (added) are told, A isn't",
    sends.length === 2 && toToken(sends, tokens.B).length === 1 && toToken(sends, tokens.C).length === 1,
    `to=${sends.map((s) => s.to).join(",")}`);
  check("expense edited: C's text is English with the new amount",
    toToken(sends, tokens.C)[0]?.body === `Aarav ${RUN} edited Dinner, ₹900`, `body=${toToken(sends, tokens.C)[0]?.body}`);

  t = Date.now();
  await call(`/api/expenses/${add.json.id}`, { method: "DELETE", bearer: A.token });
  sends = await sendsSince(t);
  check("expense deleted: only C (still involved) is told",
    sends.length === 1 && toToken(sends, tokens.C)[0]?.body === `Aarav ${RUN} deleted Dinner, ₹900`,
    `sends=${JSON.stringify(sends.map((s) => [s.to, s.body]))}`);

  t = Date.now();
  const legacy = await call(`/api/groups/${g}/expenses`, { method: "POST", bearer: B.token, body: { amount: 300, description: "Cab" } });
  sends = await sendsSince(t);
  check("legacy group expense route also pushes (equal split: A and C, not the actor B)",
    legacy.status === 201 && sends.length === 2 && toToken(sends, tokens.A).length === 1 && toToken(sends, tokens.C).length === 1,
    `status=${legacy.status} to=${sends.map((s) => s.to).join(",")}`);

  t = Date.now();
  const settle = await call("/api/settlements", { method: "POST", bearer: B.token, body: { groupId: g, amount: 100, payerId: B.id, receiverId: A.id } });
  sends = await sendsSince(t);
  check("payment recorded by the payer: the receiver is told '<payer> paid you'",
    settle.status === 201 && sends.length === 1 && toToken(sends, tokens.A)[0]?.body === `Bina ${RUN} paid you ₹100`,
    `status=${settle.status} sends=${JSON.stringify(sends.map((s) => [s.to, s.body]))}`);

  t = Date.now();
  const recorded = await call(`/api/groups/${g}/settlements`, { method: "POST", bearer: A.token, body: { amount: 50, payerId: C.id, receiverId: A.id } });
  sends = await sendsSince(t);
  check("payment recorded by the receiver: the payer is told it was recorded (legacy route)",
    recorded.status === 201 && sends.length === 1 && toToken(sends, tokens.C)[0]?.body === `Aarav ${RUN} recorded your payment of ₹50`,
    `status=${recorded.status} sends=${JSON.stringify(sends.map((s) => [s.to, s.body]))}`);

  t = Date.now();
  const undo = await call(`/api/settlements/${settle.json.id}`, { method: "DELETE", bearer: A.token });
  sends = await sendsSince(t);
  check("payment undone by the receiver: the payer is told in their language",
    undo.status === 200 && sends.length === 1 && toToken(sends, tokens.B)[0]?.body === `Aarav ${RUN} ने आपके ₹100 के भुगतान को रद्द किया`,
    `status=${undo.status} sends=${JSON.stringify(sends.map((s) => [s.to, s.body]))}`);

  t = Date.now();
  await addMembers(A, g, [D]);
  sends = await sendsSince(t);
  check("member added: only D is told, in Odia, and the tap opens the group",
    sends.length === 1 && toToken(sends, tokens.D)[0]?.body === `Aarav ${RUN} ଆପଣଙ୍କୁ ${groupName}ରେ ଯୋଡ଼ିଲେ` &&
      toToken(sends, tokens.D)[0]?.data?.path === `/group/${g}`,
    `sends=${JSON.stringify(sends.map((s) => [s.to, s.body]))}`);

  t = Date.now();
  const removed = await call(`/api/groups/${g}/members/${D.id}`, { method: "DELETE", bearer: A.token });
  sends = await sendsSince(t);
  check("member removed: D is told and the tap opens the groups list",
    removed.status === 200 && sends.length === 1 && toToken(sends, tokens.D)[0]?.data?.path === "/groups",
    `status=${removed.status} sends=${JSON.stringify(sends.map((s) => [s.to, s.body]))}`);

  t = Date.now();
  await call(`/api/groups/${g}/leave`, { method: "POST", bearer: C.token });
  sends = await sendsSince(t, 1500);
  check("leaving a group pushes nothing", sends.length === 0, `sends=${sends.length}`);

  t = Date.now();
  const solo = await call("/api/expenses", {
    method: "POST", bearer: A.token,
    body: { groupId: null, amount: 250, description: "Movie", paidById: A.id, splits: [{ userId: A.id, amount: 125 }, { userId: B.id, amount: 125 }] },
  });
  sends = await sendsSince(t);
  check("individual payment: B is told, titled 'Individual payments' in Hindi, tap opens /group/solo-transactions",
    solo.status === 201 && sends.length === 1 && toToken(sends, tokens.B)[0]?.title === "व्यक्तिगत भुगतान" &&
      toToken(sends, tokens.B)[0]?.data?.path === "/group/solo-transactions",
    `status=${solo.status} sends=${JSON.stringify(sends.map((s) => [s.to, s.title, s.data]))}`);

  t = Date.now();
  const soloSettle = await call("/api/settlements", { method: "POST", bearer: B.token, body: { groupId: null, amount: 125, payerId: B.id, receiverId: A.id } });
  sends = await sendsSince(t);
  check("individual settlement: the receiver A is told",
    soloSettle.status === 201 && sends.length === 1 && toToken(sends, tokens.A)[0]?.body === `Bina ${RUN} paid you ₹125`,
    `status=${soloSettle.status} sends=${JSON.stringify(sends.map((s) => [s.to, s.body]))}`);

  const g2Name = `Short trip ${RUN}`;
  const g2 = await createGroup(A, g2Name);
  await addMembers(A, g2, [B]);
  await sleep(2500);
  t = Date.now();
  const deleted = await call(`/api/groups/${g2}`, { method: "DELETE", bearer: A.token });
  sends = await sendsSince(t);
  check("group deleted: B is told with the group's name, tap opens the groups list",
    deleted.status === 200 && sends.length === 1 && toToken(sends, tokens.B)[0]?.title === g2Name && toToken(sends, tokens.B)[0]?.data?.path === "/groups",
    `status=${deleted.status} sends=${JSON.stringify(sends.map((s) => [s.to, s.title]))}`);

  // An expired session that was never pruned no longer counts as signed in.
  sql(`update "MobileSession" set "expiresAt" = now() - interval '1 minute' where "userId" = ${q(B.id)}`);
  t = Date.now();
  await call("/api/expenses", {
    method: "POST", bearer: A.token,
    body: { groupId: null, amount: 10, description: "Tea", paidById: A.id, splits: [{ userId: A.id, amount: 5 }, { userId: B.id, amount: 5 }] },
  });
  sends = await sendsSince(t);
  check("no push to a device whose session expired", sends.length === 0, `sends=${sends.length}`);
}

async function pruningChecks() {
  const A = await makeUser("push-prune-1", { name: `Pruner ${RUN}` });
  const B = await makeUser("push-prune-2");
  const C = await makeUser("push-prune-3");
  const dead = pushToken("dead");
  const late = pushToken("late");
  await register(B, { token: dead, platform: "android", locale: "en" });
  await register(C, { token: late, platform: "android", locale: "en" });
  const expense = (splitWith) => call("/api/expenses", {
    method: "POST", bearer: A.token,
    body: { groupId: null, amount: 20, description: "Snacks", paidById: A.id, splits: [{ userId: A.id, amount: 10 }, { userId: splitWith.id, amount: 10 }] },
  });

  await expense(B);
  await sleep(2500);
  check("a DeviceNotRegistered ticket deletes that token at once", rowFor(dead) === "");

  const before = mock.receiptQueries.length;
  await expense(C);
  await sleep(2500);
  // Checks are throttled (PUSH_RECEIPT_INTERVAL_S=1 in tests) and run only after a send that got tickets,
  // so a ticket that missed one check is picked up by a later send.
  const helper = await makeUser("push-prune-4");
  await register(helper, { token: pushToken("helper"), platform: "android", locale: "en" });
  for (let i = 0; i < 4 && rowFor(late) !== ""; i++) {
    await sleep(1200);
    await expense(helper);
    await sleep(1500);
  }
  check("due receipts are checked after a later send", mock.receiptQueries.length > before, `queries=${mock.receiptQueries.length - before}`);
  check("a DeviceNotRegistered receipt deletes that token", rowFor(late) === "");
  const runTickets = () => sql(`select count(*) from "PushTicket" t join "DeviceToken" d on d.id = t."deviceTokenId" join "User" u on u.id = d."userId" where u.email like ${q(`%-${RUN}@%`)}`);
  check("this run's answered tickets are removed", runTickets() === "0", `left=${runTickets()}`);
}

async function outageChecks() {
  const A = await makeUser("push-out-1");
  const B = await makeUser("push-out-2");
  await register(B, { token: pushToken("out"), platform: "android", locale: "en" });
  const body = { groupId: null, amount: 30, description: "Juice", paidById: A.id, splits: [{ userId: A.id, amount: 15 }, { userId: B.id, amount: 15 }] };

  mock.mode = "500";
  let started = Date.now();
  let res = await call("/api/expenses", { method: "POST", bearer: A.token, body });
  check("Expo answering 500: the expense is still saved (201) and answered quickly",
    res.status === 201 && Date.now() - started < 3000, `status=${res.status} ms=${Date.now() - started}`);
  mock.mode = "hang";
  started = Date.now();
  res = await call("/api/expenses", { method: "POST", bearer: A.token, body });
  check("Expo hanging: the response doesn't wait for it",
    res.status === 201 && Date.now() - started < 3000, `status=${res.status} ms=${Date.now() - started}`);
  mock.mode = "ok";
  await sleep(11000);
  const tokenKept = tokenCount(B.id) === 1;
  check("an Expo outage doesn't delete tokens", tokenKept);
}

async function groupCreatedStreamCheck() {
  const A = await makeUser("push-stream");
  const ctrl = new AbortController();
  const frames = [];
  const res = await fetch(BASE + "/api/events", {
    headers: { Authorization: `Bearer ${A.token}`, Accept: "text/event-stream", "X-Forwarded-For": `e2e-push-${RUN}` },
    signal: ctrl.signal,
  });
  (async () => {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = /^event: (.*)$/m.exec(raw)?.[1];
        const data = /^data: (.*)$/m.exec(raw)?.[1];
        let parsed = null;
        try { parsed = JSON.parse(data); } catch {}
        frames.push({ event, data: parsed, at: Date.now() });
      }
    }
  })().catch(() => {});
  const waitFor = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (frames.some(pred)) return true; await sleep(50); } return false; };
  await waitFor((f) => f.event === "connected", 10000);

  const g = await createGroup(A, `Fresh ${RUN}`);
  const createdEvent = await waitFor((f) => f.event === "update" && f.data?.type === "GROUP_CREATED" && f.data?.groupId === g, 2000);
  check("creating a group sends GROUP_CREATED {groupId} to the creator's stream", createdEvent);
  const guest = await call(`/api/groups/${g}/members/placeholder`, { method: "POST", bearer: A.token, body: { name: "Guest" } });
  const groupEvent = await waitFor((f) => f.event === "update" && f.data?.type === "MEMBER_ADDED" && f.data?.groupId === g, 800);
  check("the stream is subscribed to the new group at once (a group-channel event arrives within 800 ms)",
    guest.status === 201 && groupEvent, `guest=${guest.status}`);
  ctrl.abort();
}

export default async function run() {
  let server;
  try {
    server = await startMock();
  } catch (error) {
    check(`Expo mock listens on 127.0.0.1:${MOCK_PORT}`, false, String(error));
    return;
  }
  try {
    await registrationChecks();
    // Probe: the server must be pointed at the mock, or the delivery checks would test nothing.
    const probeUser = await makeUser("push-probe-1");
    const probeOther = await makeUser("push-probe-2");
    await register(probeOther, { token: pushToken("probe"), platform: "android", locale: "en" });
    const since = Date.now();
    await call("/api/expenses", {
      method: "POST", bearer: probeUser.token,
      body: { groupId: null, amount: 1, description: "probe", paidById: probeUser.id, splits: [{ userId: probeUser.id, amount: 0.5 }, { userId: probeOther.id, amount: 0.5 }] },
    });
    const reached = (await sendsSince(since)).length > 0;
    if (!check(`server sends pushes to the mock (EXPO_PUSH_API_URL=http://127.0.0.1:${MOCK_PORT}, PUSH_RECEIPT_DELAY_MS=0 PUSH_RECEIPT_INTERVAL_S=1 in the server's shell)`, reached)) return;
    await deliveryChecks();
    await pruningChecks();
    await outageChecks();
    await groupCreatedStreamCheck();
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
}

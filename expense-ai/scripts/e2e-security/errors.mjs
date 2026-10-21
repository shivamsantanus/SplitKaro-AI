import fs from "node:fs";
import { addMembers, BASE, call, check, createGroup, makeUser, q, RUN, sql } from "./lib.mjs";

const SERVER_LOG = process.env.E2E_SERVER_LOG
  ?? "C:/Users/HP/AppData/Local/Temp/claude/d--SplitKaro-AI-expense-ai/458131fc-72fe-4aa5-8d01-e462831ca27f/tasks/bn2vj2xyy.output";
const RAW = [
  /Invalid `/, /PrismaClient/, /invocation/, /Argument `/, /Unexpected token/, /Unexpected end of JSON/,
  /SyntaxError/, /TypeError/, /is not a function/, /Cannot read properties/, /Cannot destructure/,
  /is not valid JSON/, /src[\\/]/, /\.ts:\d/, /\bat \S+ \(/, /ECONNREFUSED/, /REDIS_URL/, /Can't reach database/,
];
const INVALID_BODY = "Invalid request body";
const CANARY_EMAIL = `canary-${RUN}@leak.test`;
const CANARY_UPI = `canary${RUN}@upi`;

const rawHit = (r) => RAW.find((re) => re.test(r.text));
const show = (r) => `${r.status} ${r.text.slice(0, 160).replace(/\s+/g, " ")}`;
const clean = (r) => !rawHit(r) && (r.status < 400 || (typeof r.json?.message === "string" && !("error" in (r.json ?? {}))));
const isInvalidBody = (r) => r.status === 400 && r.json?.message === INVALID_BODY;
const clean400 = (r) => r.status === 400 && clean(r);
const MALFORMED = ["{", "not json", ""];
const NON_OBJECT = ["null", "[]", "\"str\"", "42"];

async function firstBad(route, bodies, ok, opts = {}) {
  for (const rawBody of bodies) {
    const r = await call(route.path, { method: route.method, rawBody, ...opts });
    if (!ok(r)) return `body ${JSON.stringify(rawBody)} -> ${show(r)}`;
  }
  return null;
}

function logSince(offset) {
  try {
    const fd = fs.openSync(SERVER_LOG, "r");
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.max(0, size - offset));
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

export default async function run() {
  let logOffset = null;
  try { logOffset = fs.statSync(SERVER_LOG).size; } catch {}

  const a = await makeUser("err-a");
  const b = await makeUser("err-b");
  const c = await makeUser("err-c");
  const fresh = await makeUser("err-month");
  const G = await createGroup(a, `sec-err-${RUN}`);
  const added = await addMembers(a, G, [b]);
  check("setup: admin adds a member", added.status === 200 || added.status === 201, show(added));
  const auth = { bearer: a.token };
  const today = new Date().toISOString();

  const seedExp = await call("/api/expenses", { method: "POST", ...auth, body: { amount: 100, description: "err seed", groupId: G } });
  check("regression: valid group expense via /api/expenses -> 201", seedExp.status === 201, show(seedExp));
  const expenseId = seedExp.json?.id;
  const seedTxn = await call("/api/personal/transactions", {
    method: "POST", ...auth, body: { amount: 50, description: "err txn", transactionDate: today },
  });
  check("regression: valid personal transaction -> 201", seedTxn.status === 201, show(seedTxn));
  const txnId = seedTxn.json?.id;

  const routes = [
    { name: "POST /api/groups", method: "POST", path: "/api/groups" },
    { name: "PUT /api/groups/:gid", method: "PUT", path: `/api/groups/${G}` },
    { name: "POST /api/groups/:gid/members", method: "POST", path: `/api/groups/${G}/members` },
    { name: "PATCH /api/groups/:gid/members/:memberId", method: "PATCH", path: `/api/groups/${G}/members/${b.id}` },
    { name: "POST /api/groups/:gid/members/placeholder", method: "POST", path: `/api/groups/${G}/members/placeholder` },
    { name: "POST /api/groups/:gid/parse", method: "POST", path: `/api/groups/${G}/parse` },
    { name: "POST /api/groups/:gid/expenses", method: "POST", path: `/api/groups/${G}/expenses` },
    { name: "POST /api/groups/:gid/settlements", method: "POST", path: `/api/groups/${G}/settlements` },
    { name: "POST /api/expenses", method: "POST", path: "/api/expenses" },
    { name: "PUT /api/expenses/:id", method: "PUT", path: `/api/expenses/${expenseId}` },
    { name: "POST /api/settlements", method: "POST", path: "/api/settlements" },
    { name: "POST /api/personal/transactions", method: "POST", path: "/api/personal/transactions" },
    { name: "PUT /api/personal/transactions/:id", method: "PUT", path: `/api/personal/transactions/${txnId}` },
    { name: "POST /api/personal/transactions/batch", method: "POST", path: "/api/personal/transactions/batch" },
    { name: "POST /api/personal/parse", method: "POST", path: "/api/personal/parse" },
    { name: "POST /api/solo/guests", method: "POST", path: "/api/solo/guests" },
    { name: "PUT /api/me", method: "PUT", path: "/api/me" },
  ];
  // Public sign-in routes have no session to check; their own IP bucket keeps the 30/min limit clear of makeUser.
  const mobileHeaders = { "X-Forwarded-For": `e2e-sec-err-${RUN}` };
  const publicRoutes = [
    { name: "POST /api/mobile/auth/dev", method: "POST", path: "/api/mobile/auth/dev" },
    { name: "POST /api/mobile/auth/google", method: "POST", path: "/api/mobile/auth/google" },
    { name: "POST /api/mobile/auth/refresh", method: "POST", path: "/api/mobile/auth/refresh" },
    { name: "POST /api/mobile/auth/logout", method: "POST", path: "/api/mobile/auth/logout" },
  ];

  for (const route of routes) {
    const bad1 = await firstBad(route, MALFORMED, isInvalidBody, auth);
    check(`${route.name}: malformed/empty JSON -> 400 Invalid request body`, !bad1, bad1 ?? "");
    const bad2 = await firstBad(route, NON_OBJECT, isInvalidBody, auth);
    check(`${route.name}: null/array/string/number body -> 400 Invalid request body`, !bad2, bad2 ?? "");
    const bad3 = await firstBad(route, ["{", "null"], (r) => r.status === 401 && clean(r));
    check(`${route.name}: unauthenticated + bad body -> 401`, !bad3, bad3 ?? "");
  }
  for (const route of routes.filter((r) => /parse|batch/.test(r.path))) {
    const bad = await firstBad(route, ["x"], (r) => r.status === 401 && clean(r), { bearer: "not-a-real-token" });
    check(`${route.name}: invalid bearer + bad body -> 401`, !bad, bad ?? "");
  }
  for (const route of publicRoutes) {
    const bad = await firstBad(route, [...MALFORMED, ...NON_OBJECT], isInvalidBody, { headers: mobileHeaders });
    check(`${route.name}: malformed/non-object body -> 400 Invalid request body`, !bad, bad ?? "");
  }

  const put = (path, body) => call(path, { method: "PUT", ...auth, body });
  const post = (path, body, opts = auth) => call(path, { method: "POST", ...opts, body });
  let r;

  r = await put("/api/me", { name: 123 });
  check("me PUT name:123 -> 400", clean400(r), show(r));
  r = await put("/api/me", { name: null });
  check("me PUT name:null -> 400", clean400(r), show(r));
  r = await put("/api/me", { upiId: 123 });
  check("me PUT upiId:123 -> 400 static UPI message", clean400(r) && r.json?.message === "Invalid UPI ID format (e.g. name@bank)", show(r));
  r = await put("/api/me", { upiId: `erra${RUN}@okbank` });
  check("regression: me PUT valid upiId -> 200", r.status === 200 && r.json?.upiId === `erra${RUN}@okbank`, show(r));
  r = await put("/api/me", { upiId: null });
  check("me PUT upiId:null -> 200 and clears UPI", r.status === 200 && r.json?.upiId === null, show(r));
  r = await put("/api/me", { name: "Err A" });
  check("regression: me PUT valid name -> 200", r.status === 200 && r.json?.name === "Err A", show(r));

  r = await post("/api/groups", { name: 123 });
  check("groups POST name:123 -> 400", clean400(r), show(r));
  r = await put(`/api/groups/${G}`, { name: ["x"] });
  check("groups/:gid PUT name:[x] -> 400", clean400(r), show(r));
  r = await put(`/api/groups/${G}`, { simplifyDebts: false });
  check("regression: groups/:gid PUT valid toggle -> 200", r.status === 200, show(r));

  r = await post(`/api/groups/${G}/parse`, { message: 42 });
  check("parse POST message:42 -> 400", clean400(r), show(r));
  r = await post(`/api/groups/${G}/parse`, { message: "dinner with friends" });
  check("ERR-5: parse with no amount -> 400 { message } without { error }", clean400(r), show(r));
  r = await post(`/api/groups/${G}/parse`, { message: "paid 300 for dinner" });
  check("regression: parse with an amount -> 200 suggestion", r.status === 200 && r.json?.suggestion?.amount === 300, show(r));
  r = await post("/api/personal/parse", { text: 42 });
  check("personal/parse POST text:42 -> 400", clean400(r), show(r));

  r = await post("/api/expenses", { amount: 100, description: "x", groupId: G, category: 5 });
  check("expenses POST group category:5 -> clean (201 OTHER or 400)", (r.status === 201 || r.status === 400) && clean(r), show(r));
  r = await post("/api/expenses", { amount: 100, description: "x", groupId: 123 });
  check("expenses POST groupId:123 -> 400", clean400(r), show(r));
  r = await post("/api/expenses", { amount: 100, description: `Dinner ${CANARY_EMAIL}`, groupId: G, transactionDate: "garbage" });
  check("expenses POST group transactionDate:garbage -> 400 clean", clean400(r), show(r));
  check("expenses POST error body does not echo request values", !r.text.includes(CANARY_EMAIL), show(r));
  r = await post("/api/expenses", { amount: 100, description: "x", groupId: null, paidById: {}, splits: [{ userId: a.id, amount: 100 }] });
  check("expenses POST solo paidById:{} -> 400 clean", clean400(r), show(r));
  r = await post("/api/expenses", { amount: 100, description: "x", category: 7, splits: [{ userId: a.id, amount: 100 }] });
  check("expenses POST solo category:7 -> clean, not 500", r.status < 500 && clean(r), show(r));
  // Phase 4: a missing group and one the caller isn't in get the same 404, so ids can't be probed (was 403 in Phase 3).
  r = await post("/api/expenses", { amount: 100, description: "x", groupId: "not-a-uuid" });
  check("regression: expenses POST non-uuid groupId -> 404 'Group not found' clean", r.status === 404 && r.json?.message === "Group not found" && clean(r), show(r));
  r = await post("/api/expenses", { amount: 100, description: "x", groupId: "00000000-0000-4000-8000-00000000dead" });
  check("regression: expenses POST unknown groupId -> 404 'Group not found' clean", r.status === 404 && r.json?.message === "Group not found" && clean(r), show(r));

  const outsider = await makeUser("err-outsider");
  const MISSING_GROUP = "00000000-0000-4000-8000-00000000beef";
  const asOutsider = (path, body) => call(path, { method: "POST", bearer: outsider.token, body });
  const oracleRoutes = [
    ["settlements POST", (g) => asOutsider("/api/settlements", { groupId: g, amount: 5, payerId: outsider.id, receiverId: a.id })],
    ["groups/:gid/settlements POST", (g) => asOutsider(`/api/groups/${g}/settlements`, { amount: 5, payerId: outsider.id, receiverId: a.id })],
    ["groups/:gid/members POST", (g) => asOutsider(`/api/groups/${g}/members`, { emails: [c.email] })],
    ["groups/:gid/members/placeholder POST", (g) => asOutsider(`/api/groups/${g}/members/placeholder`, { name: "Oracle Guest" })],
  ];
  for (const [label, send] of oracleRoutes) {
    const existing = await send(G);
    const missing = await send(MISSING_GROUP);
    check(`${label} by a non-member, existing group -> 404 'Group not found'`, existing.status === 404 && existing.json?.message === "Group not found" && clean(existing), show(existing));
    check(`${label} by a non-member: existing and missing group give identical status and body`, existing.status === missing.status && existing.text === missing.text, `${show(existing)} | ${show(missing)}`);
  }
  const outsiderWrites = Number(sql(`select (select count(*) from "Settlement" where "groupId" = ${q(G)} and "payerId" = ${q(outsider.id)}) + (select count(*) from "User" where "placeholderGroupId" = ${q(G)} and name = 'Oracle Guest') + (select count(*) from "GroupMember" where "groupId" = ${q(G)} and "userId" = ${q(c.id)})`));
  check("non-member settlement/member/guest POSTs wrote nothing", outsiderWrites === 0, `rows=${outsiderWrites}`);

  const expPath = `/api/expenses/${expenseId}`;
  r = await put(expPath, { amount: 100, description: "x", splits: [null] });
  check("expenses/:id PUT splits:[null] -> 400", clean400(r), show(r));
  r = await put(expPath, { amount: 100, description: "x", splits: [{ userId: a.id, amount: "100" }] });
  check("expenses/:id PUT string split amount -> clean, not 500", r.status < 500 && clean(r), show(r));
  r = await put(expPath, { amount: 100, description: 5 });
  check("expenses/:id PUT description:5 -> 400", clean400(r), show(r));
  r = await put(expPath, { amount: 1000, description: `Dinner ${CANARY_EMAIL} ${CANARY_UPI}`, transactionDate: "garbage" });
  check("expenses/:id PUT transactionDate:garbage -> 400", clean400(r), show(r));
  r = await put(expPath, { amount: 120, description: "err seed edited" });
  check("regression: expenses/:id PUT valid -> 200", r.status === 200, show(r));

  r = await post("/api/settlements", { amount: 100, groupId: G, payerId: 123, receiverId: a.id });
  check("settlements POST payerId:123 -> 400", clean400(r), show(r));
  r = await post(`/api/groups/${G}/settlements`, { amount: 100, payerId: 123, receiverId: a.id });
  check("groups/:gid/settlements POST payerId:123 -> 400", clean400(r), show(r));
  r = await post(`/api/groups/${G}/settlements`, { amount: 10, payerId: b.id, receiverId: a.id });
  check("regression: groups/:gid/settlements valid -> 201", r.status === 201, show(r));
  r = await post(`/api/groups/${G}/expenses`, { amount: 100 });
  check("groups/:gid/expenses POST missing description -> 400", clean400(r), show(r));
  r = await post(`/api/groups/${G}/expenses`, { amount: 100, description: 5 });
  check("groups/:gid/expenses POST description:5 -> 400", clean400(r), show(r));
  r = await post(`/api/groups/${G}/expenses`, { amount: 60, description: "err group exp" });
  check("regression: groups/:gid/expenses valid -> 201", r.status === 201, show(r));

  r = await post("/api/personal/transactions", { amount: 100 });
  check("personal/transactions POST missing description -> 400", clean400(r), show(r));
  r = await put(`/api/personal/transactions/${txnId}`, { amount: 100, description: 5 });
  check("personal/transactions/:id PUT description:5 -> 400", clean400(r), show(r));
  r = await put(`/api/personal/transactions/${txnId}`, { amount: 75, description: "err txn edited", transactionDate: today });
  check("regression: personal/transactions/:id PUT valid -> 200", r.status === 200, show(r));
  r = await put("/api/personal/transactions/00000000-0000-4000-8000-00000000dead", { amount: 75, description: "x" });
  check("regression: personal/transactions/:id PUT unknown id -> 404", r.status === 404 && clean(r), show(r));

  r = await post("/api/personal/transactions/batch", { expenses: [null] });
  check("batch POST expenses:[null] -> 400", clean400(r), show(r));
  const batchTag = `err-batch-${RUN}`;
  r = await post("/api/personal/transactions/batch", {
    expenses: [{ amount: 10, description: batchTag, category: "FOOD", transactionDate: today }, null],
  });
  const leaked = Number(sql(`select count(*) from "PersonalTransaction" where description = ${q(batchTag)}`));
  check("batch POST with one bad item -> 400 and writes nothing", clean400(r) && leaked === 0, `${show(r)} rows=${leaked}`);
  r = await post("/api/personal/transactions/batch", { expenses: "x" });
  check("regression: batch POST expenses:string -> 400 clean", clean400(r), show(r));
  r = await post("/api/personal/transactions/batch", {
    expenses: [{ amount: 20, description: "err batch ok", category: "FOOD", transactionDate: today }],
  });
  check("regression: batch POST valid -> 201", r.status === 201, show(r));

  r = await post(`/api/groups/${G}/members`, { emails: "x@y.test" });
  check("regression: members POST emails:string -> 400 clean", clean400(r), show(r));
  r = await post(`/api/groups/${G}/members`, { emails: [c.email] });
  check("regression: members POST valid email -> 2xx", r.status === 200 || r.status === 201, show(r));
  r = await call(`/api/groups/${G}/members/${b.id}`, { method: "PATCH", ...auth, body: { role: 5 } });
  check("regression: members PATCH role:5 -> 400 clean", clean400(r), show(r));
  r = await call(`/api/groups/${G}/members/${b.id}`, { method: "PATCH", ...auth, body: { role: "ADMIN" } });
  check("regression: admin promotes a real member -> 200", r.status === 200 && r.json?.role === "ADMIN", show(r));
  r = await post(`/api/groups/${G}/members/placeholder`, { names: "x" });
  check("regression: placeholder POST names:string -> 400 clean", clean400(r), show(r));
  r = await post(`/api/groups/${G}/members/placeholder`, { name: 5 });
  check("regression: placeholder POST name:5 -> 400 clean", clean400(r), show(r));
  r = await post(`/api/groups/${G}/members/placeholder`, { name: "Err Guest" });
  check("regression: placeholder POST valid -> 201", r.status === 201, show(r));
  r = await post("/api/solo/guests", { name: 5 });
  check("regression: solo/guests POST name:5 -> 400 clean", clean400(r), show(r));
  r = await post("/api/solo/guests", { name: "Err Solo Guest" });
  check("regression: solo/guests POST valid -> 201", r.status === 201, show(r));

  const pub = (path, body) => call(path, { method: "POST", headers: mobileHeaders, body });
  r = await pub("/api/mobile/auth/dev", { email: 5, password: 5 });
  check("regression: mobile dev email:5 -> 400 clean", clean400(r), show(r));
  r = await pub("/api/mobile/auth/google", { idToken: 5 });
  check("regression: mobile google idToken:5 -> 400 clean", clean400(r), show(r));
  r = await pub("/api/mobile/auth/refresh", { refreshToken: 5 });
  check("regression: mobile refresh refreshToken:5 -> 400 clean", clean400(r), show(r));
  r = await pub("/api/mobile/auth/logout", { refreshToken: 5 });
  check("regression: mobile logout refreshToken:5 -> 400 clean", clean400(r), show(r));
  r = await pub("/api/mobile/auth/refresh", { refreshToken: c.refreshToken });
  check("regression: mobile refresh valid -> 200", r.status === 200 && typeof r.json?.accessToken === "string", show(r));

  const raceStatuses = [];
  for (let i = 0; i < 8; i++) {
    const t = await post("/api/personal/transactions", { amount: 5, description: `err race ${i}`, transactionDate: today });
    const path = `/api/personal/transactions/${t.json?.id}`;
    const pair = await Promise.all([call(path, { method: "DELETE", ...auth }), call(path, { method: "DELETE", ...auth })]);
    raceStatuses.push(...pair.map((p) => (p.status === 200 || (p.status === 404 && clean(p)) ? p.status : show(p))));
  }
  check("parallel DELETE of one transaction -> 200 + 404, never raw P2025", raceStatuses.every((s) => s === 200 || s === 404), raceStatuses.join(", "));

  const monthCases = ["month=13&year=2026", "month=0&year=2026", "month=abc&year=2026", "year=99999", "month=1&year=99999", "month=1&year=300000"];
  for (const endpoint of ["/api/personal/summary", "/api/personal/insights"]) {
    for (const qs of monthCases) {
      r = await call(`${endpoint}?${qs}`, { bearer: fresh.token });
      check(`${endpoint}?${qs} -> 400 { message }`, clean400(r), show(r));
    }
    r = await call(`${endpoint}?month=5&year=2026`, { bearer: fresh.token });
    check(`regression: ${endpoint}?month=5&year=2026 -> 200`, r.status === 200, show(r));
    r = await call(endpoint, { bearer: fresh.token });
    check(`regression: ${endpoint} with no filter -> 200`, r.status === 200, show(r));
  }
  r = await call("/api/personal/transactions?month=1&year=300000", { bearer: fresh.token });
  check("personal/transactions?month=1&year=300000 -> 400 { message }", clean400(r), show(r));
  r = await call("/api/personal/transactions?month=5&year=2026", { bearer: fresh.token });
  check("regression: personal/transactions?month=5&year=2026 -> 200", r.status === 200, show(r));

  r = await call("/api/events");
  check("regression: events unauthenticated -> 401 { message }", r.status === 401 && clean(r), show(r));
  const ctrl = new AbortController();
  try {
    const res = await fetch(`${BASE}/api/events`, { headers: { Authorization: `Bearer ${a.token}` }, signal: ctrl.signal });
    check("regression: events authenticated -> 200 event-stream", res.status === 200 && (res.headers.get("content-type") ?? "").includes("text/event-stream"), `${res.status}`);
  } catch (error) {
    check("regression: events authenticated -> 200 event-stream", false, String(error));
  } finally {
    ctrl.abort();
  }

  r = await put("/api/me", { upiId: CANARY_UPI, name: 5 });
  check("me PUT bad name with UPI canary -> 400, UPI not echoed", clean400(r) && !r.text.includes(CANARY_UPI), show(r));
  r = await post("/api/groups", { name: { email: CANARY_EMAIL } });
  check("groups POST object name with canary -> 400, not echoed", clean400(r) && !r.text.includes(CANARY_EMAIL), show(r));

  if (logOffset === null) {
    check("server log readable for the canary check", false, `missing ${SERVER_LOG}`);
    return;
  }
  await new Promise((res) => setTimeout(res, 1500));
  const log = logSince(logOffset);
  check("server log: no canary email from request bodies", log !== null && !log.includes(CANARY_EMAIL), log?.includes(CANARY_EMAIL) ? "canary email found in log" : "");
  check("server log: no canary UPI from request bodies", log !== null && !log.includes(CANARY_UPI), log?.includes(CANARY_UPI) ? "canary UPI found in log" : "");
}

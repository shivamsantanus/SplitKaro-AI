// Redis resilience and idempotency fail-open (findings publish-throws-after-commit,
// unbounded-redis-awaits-mutations, cached-gets-hang, sse-hangs-and-no-reconnect,
// offline-queue-late-execution, q6-redis-unbounded-in-area, no-idempotency-create-posts /
// idempotency-create-posts fail-open). Disrupts the shared Redis stand-in, so it runs only when
// named explicitly, alone, against dev-redis started with --chaos (or DEV_REDIS_CHAOS=1).
// The DEVCTL sender is this script's own Redis connection, so it stays usable during a fault.
import { createHash } from "node:crypto";
import { BASE, makeUser, createGroup, addMembers, sql, q, redis, check, RUN } from "../e2e-security/lib.mjs";

const BOUND = 2500;
// The spec bounds the SSE subscriber connect at 2000 ms, so a retry-and-close answer needs that plus slack.
const SSE_BOUND = 3500;
const WINDOW = 4000;
// After a window, late commands (held input, offline queue) get this long to land before we look.
const SETTLE_AFTER_WINDOW = 1500;
const FETCH_TIMEOUT = 15000;
const RECOVERY_BUDGET = 20000;
const IP = `e2e-res-${RUN}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const is2xx = (r) => r.status >= 200 && r.status < 300;
const show = (r) => `${r.status} ${r.ms}ms${r.timedOut ? " (no answer)" : ""} ${r.text.slice(0, 120)}`;
let ipCount = 0;

async function waitUntil(fn, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() >= end) return false;
    await sleep(stepMs);
  }
}

async function call(path, { method = "GET", body, bearer, headers = {} } = {}) {
  const h = { "X-Forwarded-For": IP, ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  const t0 = Date.now();
  try {
    const res = await fetch(BASE + path, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text, headers: res.headers, ms: Date.now() - t0, timedOut: false };
  } catch (error) {
    return { status: 0, json: null, text: String(error?.name ?? error), headers: new Headers(), ms: Date.now() - t0, timedOut: true };
  }
}

const devctl = async (...args) => (await redis()).sendCommand(["DEVCTL", ...args.map(String)]);

function openStream(user) {
  const ctrl = new AbortController();
  const s = { frames: [], closedAt: null };
  (async () => {
    const res = await fetch(BASE + "/api/events", {
      headers: { "X-Forwarded-For": IP, Accept: "text/event-stream", Authorization: `Bearer ${user.token}` },
      signal: ctrl.signal,
    });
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
        let data = "";
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).replace(/^ /, "");
        }
        try { data = JSON.parse(data); } catch {}
        s.frames.push({ event, data });
      }
    }
    s.closedAt = Date.now();
  })().catch(() => { if (s.closedAt === null) s.closedAt = Date.now(); });
  s.has = (event) => s.frames.some((f) => f.event === event);
  s.close = () => ctrl.abort();
  return s;
}

// One GET /api/events during a fault: it must answer within the bound, either 503 or a 200
// carrying a `retry:` line that closes (EventSource then reconnects by itself).
async function sseProbe(user, bound) {
  const ctrl = new AbortController();
  const t0 = Date.now();
  const timer = setTimeout(() => ctrl.abort(), bound + 300);
  const out = { status: 0, text: "", closed: false, ms: 0 };
  try {
    const res = await fetch(BASE + "/api/events", {
      headers: { "X-Forwarded-For": IP, Accept: "text/event-stream", Authorization: `Bearer ${user.token}` },
      signal: ctrl.signal,
    });
    out.status = res.status;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      out.text += dec.decode(value, { stream: true });
    }
    out.closed = true;
  } catch {}
  clearTimeout(timer);
  ctrl.abort();
  out.ms = Date.now() - t0;
  return out;
}
const sseAnsweredOk = (o, bound) =>
  o.ms <= bound && (o.status === 503 || (o.status === 200 && o.closed && /^retry:\s*\d+/m.test(o.text)));

async function fixture(label) {
  const [A, B, C, D] = await Promise.all(["a", "b", "c", "d"].map((t) => makeUser(`res-${label}-${t}`)));
  const tag = `res-${label}-${RUN}`;
  const G = await createGroup(A, tag);
  const add = await addMembers(A, G, [B, C]);
  if (add.status !== 201) throw new Error(`fixture ${label}: add members ${add.status} ${add.text.slice(0, 120)}`);
  return { label, tag, A, B, C, D, G };
}

const idemKeyOf = (fx, what) => `res-${fx.label}-${what}-${RUN}`;
const idemRedisKey = (userId, path, header) => `idem:v1:${userId}:POST:${path}:${sha256(header)}`;

// Every write and read the area must keep answering during a fault, all started at once so
// they land inside the window.
function startOps(fx, { idemPair }) {
  const { A, B, C, D, G, tag } = fx;
  const post = (user, path, body, headers) => call(path, { method: "POST", bearer: user.token, body, headers });
  const idemPairBody = { amount: 9, description: `${tag}-idem`, type: "EXPENSE" };
  const idemPairHeaders = { "Idempotency-Key": idemKeyOf(fx, "pair") };
  return {
    groupExpense: post(A, "/api/expenses",
      { amount: 100, description: `${tag}-gexp`, groupId: G, splits: [{ userId: A.id, amount: 50 }, { userId: B.id, amount: 50 }] },
      { "Idempotency-Key": idemKeyOf(fx, "gexp") }),
    settlement: post(A, "/api/settlements", { amount: 10, groupId: G, payerId: B.id, receiverId: A.id }),
    personal: post(A, "/api/personal/transactions", { amount: 12, description: `${tag}-pt`, type: "EXPENSE" }),
    leave: post(C, `/api/groups/${G}/leave`),
    groupPut: call(`/api/groups/${G}`, { method: "PUT", bearer: A.token, body: { name: `${tag}-renamed` } }),
    solo: post(A, "/api/expenses", { amount: 40, description: `${tag}-solo`, splits: [{ userId: A.id, amount: 20 }, { userId: B.id, amount: 20 }] }),
    memberAdd: post(A, `/api/groups/${G}/members`, { emails: [D.email] }),
    groupsGet: call("/api/groups", { bearer: A.token }),
    usersFind: call(`/api/users/find?email=${encodeURIComponent(B.email)}`, { bearer: A.token }),
    devLogin: call("/api/mobile/auth/dev", {
      method: "POST",
      body: { email: A.email, password: process.env.DEV_LOGIN_PASSWORD ?? "password" },
      headers: { "X-Forwarded-For": `${IP}-login-${++ipCount}` },
    }),
    idemPair: idemPair
      ? Promise.all([
        post(A, "/api/personal/transactions", idemPairBody, idemPairHeaders),
        post(A, "/api/personal/transactions", idemPairBody, idemPairHeaders),
      ])
      : null,
  };
}

const OP_LABELS = {
  groupExpense: "group expense POST /api/expenses (with Idempotency-Key)",
  settlement: "group settlement POST /api/settlements",
  personal: "personal POST /api/personal/transactions",
  leave: "member leave POST /api/groups/:id/leave",
  groupPut: "group rename PUT /api/groups/:id",
  solo: "individual payment POST /api/expenses",
  memberAdd: "member add POST /api/groups/:id/members (rate-limited)",
};

function checkOps(prefix, res, bound) {
  for (const [key, label] of Object.entries(OP_LABELS)) {
    check(`${prefix}: ${label} -> 2xx within ${bound} ms`, is2xx(res[key]) && res[key].ms <= bound, show(res[key]));
  }
  const g = res.groupsGet;
  const list = Array.isArray(g.json) ? g.json : [];
  check(`${prefix}: GET /api/groups -> 200 from the DB within ${bound} ms (lists the group)`,
    g.status === 200 && g.ms <= bound && list.some((x) => x?.id === res.fx.G), show(g));
  check(`${prefix}: rate-limited GET /api/users/find -> 200 within ${bound} ms`,
    res.usersFind.status === 200 && res.usersFind.ms <= bound && res.usersFind.json?.id === res.fx.B.id, show(res.usersFind));
  check(`${prefix}: rate-limited POST /api/mobile/auth/dev -> 200 within ${bound} ms`,
    res.devLogin.status === 200 && res.devLogin.ms <= bound && typeof res.devLogin.json?.accessToken === "string", show(res.devLogin));
}

const count = (where) => Number(sql(`select count(*) from ${where}`));

function checkStored(prefix, fx) {
  const { A, C, D, G, tag } = fx;
  const gexp = sql(`select count(*) || '|' || coalesce(max(e.amount), 0) || '|' || coalesce((select sum(s.amount) from "ExpenseSplit" s join "Expense" e2 on e2.id = s."expenseId" where e2.description = ${q(`${tag}-gexp`)}), 0) from "Expense" e where e.description = ${q(`${tag}-gexp`)} and e."groupId" = ${q(G)}`);
  check(`${prefix}: group expense stored exactly once (amount 100, splits sum 100)`, gexp === "1|100|100", gexp);
  const acts = count(`"Activity" where "groupId" = ${q(G)} and type = 'EXPENSE_ADDED'`);
  check(`${prefix}: exactly one EXPENSE_ADDED activity for the group expense`, acts === 1, `activities=${acts}`);
  const st = sql(`select count(*) || '|' || coalesce(max(amount), 0) from "Settlement" where "groupId" = ${q(G)}`);
  check(`${prefix}: settlement stored exactly once (amount 10)`, st === "1|10", st);
  const pt = count(`"PersonalTransaction" where "ownerId" = ${q(A.id)} and description = ${q(`${tag}-pt`)}`);
  check(`${prefix}: personal transaction stored exactly once`, pt === 1, `rows=${pt}`);
  const left = count(`"GroupMember" where "groupId" = ${q(G)} and "userId" = ${q(C.id)}`);
  const leftActs = count(`"Activity" where "groupId" = ${q(G)} and type = 'MEMBER_LEFT'`);
  check(`${prefix}: leave committed (membership gone, one MEMBER_LEFT activity)`, left === 0 && leftActs === 1, `member=${left} activities=${leftActs}`);
  const name = sql(`select name from "Group" where id = ${q(G)}`);
  check(`${prefix}: group rename stored`, name === `${tag}-renamed`, name);
  const solo = count(`"Expense" where description = ${q(`${tag}-solo`)} and "groupId" is null and "paidById" = ${q(A.id)}`);
  check(`${prefix}: individual payment stored exactly once`, solo === 1, `rows=${solo}`);
  const added = count(`"GroupMember" where "groupId" = ${q(G)} and "userId" = ${q(D.id)}`);
  check(`${prefix}: member add stored exactly once`, added === 1, `rows=${added}`);
}

async function checkIdemFailOpen(prefix, fx, pair) {
  const [p1, p2] = pair;
  check(`${prefix}: two personal POSTs with the same Idempotency-Key both 201 within ${BOUND} ms (fail open)`,
    p1.status === 201 && p2.status === 201 && p1.ms <= BOUND && p2.ms <= BOUND, `${show(p1)} | ${show(p2)}`);
  const rows = count(`"PersonalTransaction" where "ownerId" = ${q(fx.A.id)} and description = ${q(`${fx.tag}-idem`)}`);
  check(`${prefix}: same-key pair while Redis is unavailable stores 2 rows (documented fail-open)`, rows === 2, `rows=${rows}`);
}

async function checkNoLateIdemKeys(prefix, fx) {
  const r = await redis();
  const keys = await r.keys(`idem:v1:${fx.A.id}:*`);
  const pairKey = idemRedisKey(fx.A.id, "/api/personal/transactions", idemKeyOf(fx, "pair"));
  const gexpKey = idemRedisKey(fx.A.id, "/api/expenses", idemKeyOf(fx, "gexp"));
  check(`${prefix}: after the window no late idem:* key for the requests that failed open`,
    keys.length === 0 && (await r.exists(pairKey)) === 0 && (await r.exists(gexpKey)) === 0,
    keys.length ? `found ${keys.length}: ${(await Promise.all(keys.map((k) => r.get(k)))).map((v) => String(v).slice(0, 60)).join(" ; ")}` : "");
}

// The SSE client must get a live group event again and the read-through cache must refill.
async function checkRecovery(prefix, fx, step = "recovery -> ") {
  const { A, B, G, tag } = fx;
  const t0 = Date.now();
  let delivered = false;
  let attempts = 0;
  let last = "";
  while (!delivered && Date.now() - t0 < RECOVERY_BUDGET) {
    attempts++;
    const s = openStream(B);
    await waitUntil(() => s.has("connected") || s.closedAt !== null, 5000);
    if (s.has("connected")) {
      const r = await call("/api/expenses", {
        method: "POST", bearer: A.token,
        body: { amount: 2, description: `${tag}-recovery-${attempts}`, groupId: G, splits: [{ userId: A.id, amount: 1 }, { userId: B.id, amount: 1 }] },
      });
      last = show(r);
      delivered = r.status === 201 && await waitUntil(
        () => s.frames.some((f) => f.event === "update" && f.data?.groupId === G && f.data?.type === "EXPENSE_ADDED"), 3000);
    } else {
      last = `stream closed before connected: ${JSON.stringify(s.frames).slice(0, 120)}`;
    }
    s.close();
    if (!delivered) await sleep(1000);
  }
  check(`${prefix}: ${step}an SSE client receives a group EXPENSE_ADDED event within ${RECOVERY_BUDGET / 1000} s`,
    delivered, `attempts=${attempts} after ${Date.now() - t0}ms; last=${last}`);

  const g = await call("/api/groups", { bearer: A.token });
  const r = await redis();
  const key = `groups:${A.id}:active`;
  const cached = g.status === 200 && await waitUntil(async () => (await r.exists(key)) === 1, 3000);
  check(`${prefix}: ${step}GET /api/groups 200 fills the groups cache key`, cached, `${show(g)} exists=${await r.exists(key)}`);
}

async function scenario(label, devctlArgs, { idemPair, sse = "probe", lateRateLimit = false }) {
  const prefix = `${label} (DEVCTL ${devctlArgs.join(" ")})`;
  const fx = await fixture(label);
  const stream = sse === "live" ? openStream(fx.B) : null;
  if (stream) await waitUntil(() => stream.has("connected") || stream.closedAt !== null, 5000);

  await devctl(...devctlArgs);
  const windowEnd = Date.now() + WINDOW;
  const ops = startOps(fx, { idemPair });
  const sseResult = sse === "probe" ? sseProbe(fx.B, SSE_BOUND) : null;
  const keys = Object.keys(ops).filter((k) => ops[k]);
  const values = await Promise.all(keys.map((k) => ops[k]));
  const res = Object.fromEntries(keys.map((k, i) => [k, values[i]]));
  res.fx = fx;

  checkOps(prefix, res, BOUND);
  if (sseResult) {
    const o = await sseResult;
    check(`${prefix}: GET /api/events answers within ${SSE_BOUND} ms (200 with a retry: line that closes, or 503)`,
      sseAnsweredOk(o, SSE_BOUND), `${o.status} closed=${o.closed} ${o.ms}ms ${JSON.stringify(o.text.slice(0, 100))}`);
  }
  if (stream) {
    check(`${prefix}: an open SSE stream stays connected (not torn down) by publish errors`, stream.closedAt === null && stream.has("connected"));
    stream.close();
  }

  await sleep(Math.max(0, windowEnd - Date.now()) + SETTLE_AFTER_WINDOW);
  checkStored(prefix, fx);
  if (res.idemPair) await checkIdemFailOpen(prefix, fx, res.idemPair);

  await checkRecovery(prefix, fx);
  // Only after recovery: a reconnected client has flushed anything it queued during the fault.
  if (res.idemPair) await checkNoLateIdemKeys(prefix, fx);
  if (lateRateLimit) {
    const v = await (await redis()).get(`ratelimit:users-find:${fx.A.id}`);
    check(`${prefix}: a rate-limit INCR issued during the outage never runs late after recovery`, v === null, `ratelimit:users-find=${v}`);
  }
}

// Regression with Redis healthy: the same flows, exact statuses and stored values, live SSE,
// caching, and idempotent replay (the fail-open behaviour must be limited to outages).
export async function healthyBaseline() {
  const prefix = "healthy Redis";
  const fx = await fixture("base");
  const ops = startOps(fx, { idemPair: false });
  const keys = Object.keys(ops).filter((k) => ops[k]);
  const values = await Promise.all(keys.map((k) => ops[k]));
  const res = Object.fromEntries(keys.map((k, i) => [k, values[i]]));
  res.fx = fx;
  const expected = { groupExpense: 201, settlement: 201, personal: 201, leave: 200, groupPut: 200, solo: 201, memberAdd: 201 };
  for (const [key, status] of Object.entries(expected)) {
    check(`${prefix}: ${OP_LABELS[key]} -> ${status}`, res[key].status === status, show(res[key]));
  }
  check(`${prefix}: GET /api/groups -> 200 listing the group`,
    res.groupsGet.status === 200 && Array.isArray(res.groupsGet.json) && res.groupsGet.json.some((g) => g?.id === fx.G), show(res.groupsGet));
  check(`${prefix}: GET /api/users/find -> 200`, res.usersFind.status === 200 && res.usersFind.json?.id === fx.B.id, show(res.usersFind));
  check(`${prefix}: POST /api/mobile/auth/dev -> 200`, res.devLogin.status === 200, show(res.devLogin));
  checkStored(prefix, fx);
  await checkRecovery(prefix, fx, "");

  const body = { amount: 7, description: `${fx.tag}-replay`, type: "EXPENSE" };
  const headers = { "Idempotency-Key": idemKeyOf(fx, "replay") };
  const r1 = await call("/api/personal/transactions", { method: "POST", bearer: fx.A.token, body, headers });
  const r2 = await call("/api/personal/transactions", { method: "POST", bearer: fx.A.token, body, headers });
  const rows = count(`"PersonalTransaction" where "ownerId" = ${q(fx.A.id)} and description = ${q(body.description)}`);
  check(`${prefix}: same Idempotency-Key twice -> 201 then replayed 201 (Idempotent-Replayed: true, same id), 1 row`,
    r1.status === 201 && r2.status === 201 && r2.headers.get("idempotent-replayed") === "true" && r2.json?.id === r1.json?.id && rows === 1,
    `${r1.status}/${r2.status} replayed=${r2.headers.get("idempotent-replayed")} rows=${rows}`);
}

const devStats = async () => JSON.parse(String(await devctl("STATS")));
// The Redis connections subscribed to any of these channels, with the channels each holds.
const holders = (stats, channels) => stats.subscribed.filter((c) => c.channels.some((ch) => channels.includes(ch)));

async function openAllConnected(users) {
  const streams = users.map((u) => openStream(u));
  await waitUntil(() => streams.every((s) => s.has("connected") || s.closedAt !== null), 8000);
  return streams;
}

// One subscriber connection per server process, shared by every stream, and what a lost
// connection does to all of them at once.
async function sharedSubscriber() {
  const prefix = "shared subscriber";
  const users = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => makeUser(`res-shared-${i}`)));
  const channels = users.map((u) => `user:${u.id}`);
  const streams = await openAllConnected(users);
  check(`${prefix}: 6 parallel streams of 6 different users connect`, streams.every((s) => s.has("connected")),
    `connected=${streams.filter((s) => s.has("connected")).length}/6`);
  let stats = await devStats();
  const first = holders(stats, channels);
  check(`${prefix}: dev-redis shows exactly 1 connection holding all 6 user channels`,
    first.length === 1 && channels.every((ch) => first[0].channels.includes(ch)),
    `holders=${first.length} channels=${first[0]?.channels.length}`);
  check(`${prefix}: it is the only pub/sub connection to Redis (the server holds no per-stream connections)`,
    stats.subscribed.length === 1, `subscribedConnections=${stats.subscribed.length} totalConnections=${stats.connections}`);

  const r = await redis();
  const probes = await Promise.all(users.map(async (u) => {
    const nonce = `res-shared-${u.id}-${Date.now()}`;
    await r.publish(`user:${u.id}`, JSON.stringify({ type: "E2E_PROBE", userId: u.id, nonce, timestamp: new Date().toISOString() }));
    return nonce;
  }));
  const gotOwn = (s, i) => s.frames.some((f) => f.data?.nonce === probes[i]);
  await waitUntil(() => streams.every(gotOwn), 3000);
  await sleep(300);
  const crossed = streams.filter((s, i) => probes.some((n, j) => j !== i && s.frames.some((f) => f.data?.nonce === n))).length;
  check(`${prefix}: each stream gets its own user's event and none of the other 5`,
    streams.every(gotOwn) && crossed === 0, `own=${streams.filter(gotOwn).length}/6 crossed=${crossed}`);

  // Redis "killed and restarted": every socket closes and connects are refused for the window,
  // which outlasts the probe below (a connect still retrying when Redis returns just succeeds).
  await devctl("DOWN", WINDOW);
  const killedAt = Date.now();
  const allEnded = await waitUntil(() => streams.every((s) => s.closedAt !== null), 3000);
  check(`${prefix}: Redis killed mid-stream -> all 6 streams end within 3 s (events meanwhile would be lost)`,
    allEnded, `ended=${streams.filter((s) => s.closedAt !== null).length}/6 after=${Date.now() - killedAt}ms`);
  const during = await sseProbe(users[0], SSE_BOUND);
  check(`${prefix}: a stream opened while Redis is down answers within ${SSE_BOUND} ms with a retry: line and closes`,
    sseAnsweredOk(during, SSE_BOUND) && !/event: connected/.test(during.text),
    `${during.status} closed=${during.closed} ${during.ms}ms ${JSON.stringify(during.text.slice(0, 80))}`);

  await sleep(Math.max(0, killedAt + WINDOW - Date.now()) + 1200);
  let again = [];
  const recovered = await waitUntil(async () => {
    again.forEach((s) => s.close());
    again = await openAllConnected(users);
    return again.every((s) => s.has("connected"));
  }, RECOVERY_BUDGET, 1000);
  check(`${prefix}: after the restart, new streams for all 6 users connect`, recovered,
    `connected=${again.filter((s) => s.has("connected")).length}/6`);
  stats = await devStats();
  const second = holders(stats, channels);
  check(`${prefix}: after the restart, again exactly 1 (new) connection holds all 6 channels`,
    second.length === 1 && second[0].id !== first[0]?.id && channels.every((ch) => second[0].channels.includes(ch)),
    `holders=${second.length} oldId=${first[0]?.id} newId=${second[0]?.id}`);
  const nonce = `res-shared-after-${Date.now()}`;
  await r.publish(channels[2], JSON.stringify({ type: "E2E_PROBE", userId: users[2].id, nonce, timestamp: new Date().toISOString() }));
  const delivered = await waitUntil(() => again[2].frames.some((f) => f.data?.nonce === nonce), 3000);
  check(`${prefix}: after the restart, events are delivered again`, delivered);

  again.forEach((s) => s.close());
  let left = [];
  await waitUntil(async () => {
    left = holders(await devStats(), channels);
    return left.length === 0;
  }, 3000);
  check(`${prefix}: once every stream closes, none of the 6 channels is subscribed any more`, left.length === 0,
    left.map((c) => c.channels.filter((ch) => channels.includes(ch)).length).join(","));
}

export default async function run() {
  try {
    const reply = await devctl("RESET");
    check("dev-redis accepts DEVCTL RESET (chaos commands enabled)", reply === "OK", String(reply));
  } catch (error) {
    check("dev-redis accepts DEVCTL (start dev-redis with --chaos or DEV_REDIS_CHAOS=1, then rerun this area)", false, String(error?.message ?? error));
    return;
  }
  try {
    await healthyBaseline();
    await sharedSubscriber();
    await scenario("error-publish", ["ERROR", WINDOW, "publish"], { idemPair: false, sse: "live" });
    await scenario("error-all", ["ERROR", WINDOW], { idemPair: true });
    await scenario("hang", ["HANG", WINDOW], { idemPair: true });
    await scenario("hang-drop", ["HANG", WINDOW, "DROP"], { idemPair: true });
    await scenario("down", ["DOWN", WINDOW], { idemPair: true, lateRateLimit: true });
  } finally {
    await devctl("RESET").catch(() => {});
  }
}

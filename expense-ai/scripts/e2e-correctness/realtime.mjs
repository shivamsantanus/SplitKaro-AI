// Realtime (SSE /api/events) periodic re-validation: finding sse-auth-only-at-connect.
// Needs the server started with REALTIME_REVALIDATE_MS (e.g. 3000); the override only works off
// production with a local DATABASE_URL.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { BASE, makeUser, createGroup, addMembers, call, sql, q, redis, check, RUN } from "../e2e-security/lib.mjs";

const require = createRequire(process.cwd() + "/package.json");
const { encode } = require("next-auth/jwt");

const INTERVAL = Number(process.env.REALTIME_REVALIDATE_MS) || 60000;
// "Within ~2x the interval": one full tick plus jitter plus request/teardown slack.
const CLOSE_BUDGET = 2 * INTERVAL + 2000;
const NOT_DELIVERED_WINDOW = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (fn()) return true;
    if (Date.now() >= end) return false;
    await sleep(stepMs);
  }
}

function openStream({ bearer, cookie } = {}) {
  const ctrl = new AbortController();
  const s = { ctrl, status: null, contentType: null, frames: [], closedAt: null, openedAt: Date.now(), error: null };
  const headers = { "X-Forwarded-For": `e2e-rt-${RUN}`, Accept: "text/event-stream" };
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  if (cookie) headers.Cookie = cookie;
  (async () => {
    const res = await fetch(BASE + "/api/events", { headers, signal: ctrl.signal, redirect: "manual" });
    s.status = res.status;
    s.contentType = res.headers.get("content-type");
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
        let retry = null;
        const dataLines = [];
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
          else if (/^retry:\s*\d+$/.test(line)) retry = Number(line.slice(6));
        }
        let data = dataLines.join("\n");
        try { data = JSON.parse(data); } catch {}
        s.frames.push({ event, data, retry, at: Date.now() });
      }
    }
    s.closedAt = Date.now();
  })().catch((error) => {
    if (s.closedAt === null) s.closedAt = Date.now();
    if (!ctrl.signal.aborted) s.error = String(error);
  });
  s.has = (event) => s.frames.some((f) => f.event === event);
  s.connected = () => waitUntil(() => s.has("connected") || s.closedAt !== null, 15000);
  s.got = (nonce) => s.frames.some((f) => f.event === "update" && f.data && f.data.nonce === nonce);
  s.close = () => ctrl.abort();
  return s;
}

async function publish(channel, payload) {
  const r = await redis();
  const nonce = randomUUID();
  await r.publish(channel, JSON.stringify({ type: "E2E_PROBE", timestamp: new Date().toISOString(), ...payload, nonce }));
  return nonce;
}

async function deliveredWithin(stream, channel, payload, ms = 3000) {
  const nonce = await publish(channel, payload);
  return waitUntil(() => stream.got(nonce), ms);
}

async function notDelivered(stream, channel, payload) {
  const nonce = await publish(channel, payload);
  await sleep(NOT_DELIVERED_WINDOW);
  return !stream.got(nonce);
}

const shortBearer = (user, maxAge) => encode({
  secret: process.env.NEXTAUTH_SECRET,
  salt: "splitkaro.mobile-access-token",
  maxAge,
  token: { sub: user.id, id: user.id, email: user.email, name: user.tag, provider: "dev" },
});

async function shortCookie(user, maxAge) {
  const token = await encode({
    secret: process.env.NEXTAUTH_SECRET,
    maxAge,
    token: { sub: user.id, id: user.id, email: user.email, name: user.tag, provider: "dev-credentials" },
  });
  const name = (process.env.NEXTAUTH_URL ?? "").startsWith("https://")
    ? "__Secure-next-auth.session-token"
    : "next-auth.session-token";
  return `${name}=${token}`;
}

// Each scenario returns [name, ok, extra] rows so parallel scenarios print in a stable order.
async function expectReauthClose(rows, label, stream, budget = CLOSE_BUDGET) {
  const closed = await waitUntil(() => stream.closedAt !== null, budget);
  const ms = stream.closedAt ? stream.closedAt - stream.openedAt : null;
  rows.push([`${label}: stream receives 'event: reauth' before closing`, stream.has("reauth"),
    `events=${stream.frames.map((f) => f.event).join(",")}`]);
  rows.push([`${label}: stream closes within ~2x revalidate interval (${budget} ms)`, closed, `closedAfter=${ms}`]);
}

async function scenarioRevokeAll() {
  const rows = [];
  const first = await makeUser("rt-revoke");
  const second = await makeUser("rt-revoke");
  const third = await makeUser("rt-revoke");
  const tokens = [first.token, first.token, second.token, second.token, third.token, third.token];
  const streams = tokens.map((t) => openStream({ bearer: t }));
  await Promise.all(streams.map((s) => s.connected()));
  rows.push(["revoke-all: 6 concurrent bearer streams of one user open with 200 text/event-stream + connected",
    streams.every((s) => s.status === 200 && /text\/event-stream/.test(s.contentType ?? "") && s.has("connected")),
    `statuses=${streams.map((s) => s.status).join(",")}`]);
  await sleep(300);
  const revokedAt = Date.now();
  const res = await call("/api/mobile/auth/sessions", { method: "DELETE", bearer: first.token });
  rows.push(["revoke-all: DELETE /api/mobile/auth/sessions -> 200, revoked >= 3, no MobileSession rows left",
    res.status === 200 && res.json?.revoked >= 3 && sql(`select count(*) from "MobileSession" where "userId" = ${q(first.id)}`) === "0",
    `status=${res.status} revoked=${res.json?.revoked}`]);
  const allClosed = await waitUntil(() => streams.every((s) => s.closedAt !== null), CLOSE_BUDGET);
  rows.push([`revoke-all: every one of the user's 6 bearer streams closes within ${CLOSE_BUDGET} ms`, allClosed,
    `closed=${streams.filter((s) => s.closedAt !== null).length}/6 after=${Date.now() - revokedAt}ms`]);
  rows.push(["revoke-all: every closed bearer stream got 'event: reauth' first", streams.every((s) => s.has("reauth")),
    `withReauth=${streams.filter((s) => s.has("reauth")).length}/6`]);
  rows.push(["revoke-all: no stream errored or answered 500", streams.every((s) => s.status !== 500 && !s.error),
    streams.map((s) => s.error).filter(Boolean).join("; ")]);

  const late = openStream({ bearer: first.token });
  await late.connected();
  const lateClosed = late.status === 401 || (await waitUntil(() => late.closedAt !== null, CLOSE_BUDGET));
  rows.push(["revoke-all: a new stream with the revoked access token -> 401, or reauth + close within ~2x interval",
    late.status === 401 || (lateClosed && late.has("reauth")), `status=${late.status} events=${late.frames.map((f) => f.event).join(",")}`]);
  late.close();
  streams.forEach((s) => s.close());
  return rows;
}

async function scenarioLogout() {
  const rows = [];
  const user = await makeUser("rt-logout");
  const keep = await makeUser("rt-logout");
  const stream = openStream({ bearer: user.token });
  const other = openStream({ bearer: keep.token });
  await Promise.all([stream.connected(), other.connected()]);
  const res = await call("/api/mobile/auth/logout", { method: "POST", body: { refreshToken: user.refreshToken } });
  rows.push(["logout: POST /api/mobile/auth/logout -> 204 and only that session row is gone",
    res.status === 204 && sql(`select count(*) from "MobileSession" where "userId" = ${q(user.id)}`) === "1", `status=${res.status}`]);
  await expectReauthClose(rows, "logout (single session revoked)", stream);
  rows.push(["logout: the same user's stream on another, still-valid session stays open (no reauth)",
    other.closedAt === null && !other.has("reauth"), `events=${other.frames.map((f) => f.event).join(",")}`]);
  rows.push(["logout: the other session's stream still receives user-channel events",
    await deliveredWithin(other, `user:${user.id}`, { userId: user.id })]);
  stream.close();
  other.close();
  return rows;
}

async function scenarioExpiredSessionRow() {
  const rows = [];
  const user = await makeUser("rt-sessexp");
  const stream = openStream({ bearer: user.token });
  await stream.connected();
  // Edge: an expired-but-unpruned MobileSession row counts as revoked.
  sql(`update "MobileSession" set "expiresAt" = now() - interval '1 minute' where "userId" = ${q(user.id)}`);
  await expectReauthClose(rows, "MobileSession row past expiresAt (not pruned)", stream);
  stream.close();
  return rows;
}

async function scenarioUserDeletedBearer() {
  const rows = [];
  const user = await makeUser("rt-gone-b");
  const stream = openStream({ bearer: user.token });
  await stream.connected();
  rows.push(["user deleted (bearer): stream connected before the delete", stream.has("connected"), `status=${stream.status}`]);
  sql(`delete from "User" where id = ${q(user.id)}`);
  rows.push(["user deleted (bearer): User row is gone", sql(`select count(*) from "User" where id = ${q(user.id)}`) === "0"]);
  await expectReauthClose(rows, "user deleted (bearer)", stream);
  stream.close();
  return rows;
}

async function scenarioUserDeletedCookie() {
  const rows = [];
  const user = await makeUser("rt-gone-c");
  const cookie = await shortCookie(user, 3600);
  const stream = openStream({ cookie });
  await stream.connected();
  rows.push(["user deleted (cookie): web cookie stream opens with 200 + connected", stream.status === 200 && stream.has("connected"),
    `status=${stream.status}`]);
  sql(`delete from "User" where id = ${q(user.id)}`);
  await expectReauthClose(rows, "user deleted (cookie)", stream);
  stream.close();
  return rows;
}

async function scenarioUserBecamePlaceholder() {
  const rows = [];
  const user = await makeUser("rt-placeholder");
  const stream = openStream({ cookie: await shortCookie(user, 3600) });
  await stream.connected();
  sql(`update "User" set "isPlaceholder" = true where id = ${q(user.id)}`);
  await expectReauthClose(rows, "user turned into a placeholder (cookie)", stream);
  stream.close();
  return rows;
}

async function scenarioExpiry(kind) {
  const rows = [];
  const user = await makeUser(`rt-exp-${kind}`);
  const maxAge = 5;
  const expMs = Date.now() + maxAge * 1000;
  const stream = kind === "bearer"
    ? openStream({ bearer: await shortBearer(user, maxAge) })
    : openStream({ cookie: await shortCookie(user, maxAge) });
  await stream.connected();
  rows.push([`${kind} token with 5 s lifetime: stream opens with 200 + connected`, stream.status === 200 && stream.has("connected"),
    `status=${stream.status}`]);
  await sleep(Math.max(0, expMs - Date.now() - 1500));
  rows.push([`${kind} token with 5 s lifetime: stream still open shortly before exp`, stream.closedAt === null && !stream.has("reauth")]);
  const closed = await waitUntil(() => stream.closedAt !== null, Math.max(0, expMs - Date.now()) + CLOSE_BUDGET);
  rows.push([`${kind} token expired: stream receives 'event: reauth' before closing`, stream.has("reauth"),
    `events=${stream.frames.map((f) => f.event).join(",")}`]);
  rows.push([`${kind} token expired: stream closes within exp + ~2x interval (strict exp, no 15 s tolerance)`, closed,
    `closedAfterExp=${stream.closedAt ? stream.closedAt - expMs : null}ms`]);
  rows.push([`${kind} token expired: stream did not close before exp`, stream.closedAt === null || stream.closedAt >= expMs - 1000]);
  stream.close();
  return rows;
}

async function scenarioLostMemberRemoved() {
  const rows = [];
  const admin = await makeUser("rt-rm-admin");
  const member = await makeUser("rt-rm-member");
  const gid = await createGroup(admin, `rt-rm-${RUN}`);
  const add = await addMembers(admin, gid, [member]);
  rows.push(["lost MEMBER_REMOVED: setup add member -> 2xx", add.status >= 200 && add.status < 300, `status=${add.status}`]);
  const stream = openStream({ bearer: member.token });
  await stream.connected();
  rows.push(["lost MEMBER_REMOVED: member stream receives group events while a member (regression)",
    await deliveredWithin(stream, `group:${gid}`, { groupId: gid })]);
  // Simulates a lost publish: the membership row goes away, nothing is announced.
  sql(`delete from "GroupMember" where "groupId" = ${q(gid)} and "userId" = ${q(member.id)}`);
  await sleep(CLOSE_BUDGET);
  rows.push(["lost MEMBER_REMOVED: after the next revalidation tick the removed member gets no more group events",
    await notDelivered(stream, `group:${gid}`, { groupId: gid })]);
  rows.push(["lost MEMBER_REMOVED: the member's stream stays open (no reauth) and user events still arrive",
    stream.closedAt === null && !stream.has("reauth") && (await deliveredWithin(stream, `user:${member.id}`, { userId: member.id })),
    `closed=${stream.closedAt !== null} events=${stream.frames.map((f) => f.event).join(",")}`]);
  stream.close();
  return rows;
}

async function scenarioLostMemberAdded() {
  const rows = [];
  const admin = await makeUser("rt-add-admin");
  const member = await makeUser("rt-add-member");
  const gid = await createGroup(admin, `rt-add-${RUN}`);
  const stream = openStream({ bearer: member.token });
  await stream.connected();
  rows.push(["lost MEMBER_ADDED: a non-member stream does not get the group's events",
    await notDelivered(stream, `group:${gid}`, { groupId: gid })]);
  sql(`insert into "GroupMember" (id, role, "createdAt", "groupId", "userId") values (${q(randomUUID())}, 'MEMBER', now(), ${q(gid)}, ${q(member.id)})`);
  await sleep(CLOSE_BUDGET);
  rows.push(["lost MEMBER_ADDED: after the next revalidation tick the added member receives group events",
    await deliveredWithin(stream, `group:${gid}`, { groupId: gid })]);
  stream.close();
  return rows;
}

async function scenarioHealthy() {
  const rows = [];
  const user = await makeUser("rt-healthy");
  const gid = await createGroup(user, `rt-healthy-${RUN}`);
  const bearerStream = openStream({ bearer: user.token });
  const cookieStream = openStream({ cookie: await shortCookie(user, 3600) });
  // Edge: tokens minted before the fix carry no sid; they fall back to exp only and must not be closed.
  const noSidStream = openStream({ bearer: await shortBearer(user, 600) });
  const streams = [["bearer", bearerStream], ["cookie", cookieStream], ["no-sid bearer", noSidStream]];
  await Promise.all(streams.map(([, s]) => s.connected()));
  for (const [label, s] of streams) {
    rows.push([`healthy ${label} stream: 200 text/event-stream + connected (regression)`,
      s.status === 200 && /text\/event-stream/.test(s.contentType ?? "") && s.has("connected"), `status=${s.status}`]);
    // A `retry:` sticks to the EventSource for its lifetime, so a healthy stream must reset the 15 s outage value.
    const retry = s.frames.find((f) => f.event === "connected")?.retry ?? null;
    rows.push([`healthy ${label} stream: the connected frame resets the reconnect delay (retry: <= 5000)`,
      retry !== null && retry > 0 && retry <= 5000, `retry=${retry}`]);
  }
  await sleep(3 * INTERVAL + 1000);
  for (const [label, s] of streams) {
    rows.push([`healthy ${label} stream: stays open across 3 revalidation ticks with no reauth`, s.closedAt === null && !s.has("reauth"),
      `events=${s.frames.map((f) => f.event).join(",")}`]);
  }
  const groupNonce = await publish(`group:${gid}`, { groupId: gid });
  const userNonce = await publish(`user:${user.id}`, { userId: user.id });
  await waitUntil(() => streams.every(([, s]) => s.got(groupNonce) && s.got(userNonce)), 3000);
  for (const [label, s] of streams) {
    rows.push([`healthy ${label} stream: still receives group and user events after the ticks`, s.got(groupNonce) && s.got(userNonce)]);
  }
  const exp = await call("/api/expenses", { method: "POST", bearer: user.token, body: { amount: 12.5, description: `rt-${RUN}`, groupId: gid } });
  rows.push(["healthy: real group expense POST -> 201", exp.status === 201, `status=${exp.status}`]);
  const gotReal = await waitUntil(() => streams.every(([, s]) =>
    s.frames.some((f) => f.event === "update" && f.data?.type === "EXPENSE_ADDED" && f.data?.groupId === gid)), 4000);
  rows.push(["healthy: all three streams receive the real EXPENSE_ADDED update", gotReal]);
  streams.forEach(([, s]) => s.close());
  return rows;
}

async function scenarioGroupDeletedApi() {
  const rows = [];
  const admin = await makeUser("rt-gdel-admin");
  const member = await makeUser("rt-gdel-member");
  const gid = await createGroup(admin, `rt-gdel-${RUN}`);
  await addMembers(admin, gid, [member]);
  const stream = openStream({ bearer: member.token });
  await stream.connected();
  rows.push(["GROUP_DELETED (API): member stream receives group events before the delete (regression)",
    await deliveredWithin(stream, `group:${gid}`, { groupId: gid })]);
  const del = await call(`/api/groups/${gid}`, { method: "DELETE", bearer: admin.token });
  rows.push(["GROUP_DELETED (API): admin DELETE of a settled group -> 200, Group row gone",
    del.status === 200 && sql(`select count(*) from "Group" where id = ${q(gid)}`) === "0", `status=${del.status}`]);
  const gotDeleted = await waitUntil(() => stream.frames.some((f) =>
    f.event === "update" && f.data?.type === "GROUP_DELETED" && f.data?.groupId === gid), 2000);
  rows.push(["GROUP_DELETED (API): member stream receives an update with type GROUP_DELETED and the groupId", gotDeleted,
    `updates=${stream.frames.filter((f) => f.event === "update").map((f) => f.data?.type).join(",")}`]);
  rows.push(["GROUP_DELETED (API): a later event on group:<gid> is not delivered (published right after the delete)",
    await notDelivered(stream, `group:${gid}`, { groupId: gid })]);
  rows.push(["GROUP_DELETED (API): member stream stays open and keeps receiving user events",
    stream.closedAt === null && (await deliveredWithin(stream, `user:${member.id}`, { userId: member.id }))]);
  stream.close();
  return rows;
}

async function scenarioGroupDeletedEvent() {
  const rows = [];
  const admin = await makeUser("rt-gdev-admin");
  const gid = await createGroup(admin, `rt-gdev-${RUN}`);
  const stream = openStream({ bearer: admin.token });
  await stream.connected();
  rows.push(["GROUP_DELETED (event): stream receives group events before (regression)",
    await deliveredWithin(stream, `group:${gid}`, { groupId: gid })]);
  sql(`delete from "Group" where id = ${q(gid)}`);
  // The probe follows immediately, well inside one tick, so only the GROUP_DELETED handler can drop it.
  const r = await redis();
  await r.publish(`group:${gid}`, JSON.stringify({ type: "GROUP_DELETED", groupId: gid, timestamp: new Date().toISOString() }));
  rows.push(["GROUP_DELETED (event): a group event published right after GROUP_DELETED on group:<gid> is not delivered",
    await notDelivered(stream, `group:${gid}`, { groupId: gid })]);
  rows.push(["GROUP_DELETED (event): the GROUP_DELETED update itself is forwarded to the client",
    stream.frames.some((f) => f.event === "update" && f.data?.type === "GROUP_DELETED" && f.data?.groupId === gid)]);
  stream.close();
  return rows;
}

// Runs in a child process against src/lib/redis.ts + idempotency.ts with node:net patched: the live
// server can't be pushed into these timing windows without DEVCTL. Self-contained (it is stringified).
async function redisLifecycleHarness() {
  const net = (await import("node:net")).default;
  const { createHash, randomUUID: uuid } = await import("node:crypto");
  const port = Number(new URL(process.env.REDIS_URL).port || 6379);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ctl = { connectDelay: 0, holdReplies: false };
  const sockets = [];
  const createConnection = net.createConnection;
  net.createConnection = function (...args) {
    const socket = createConnection.apply(this, args);
    if (Number(args[0]?.port) !== port) return socket;
    sockets.push(socket);
    const emit = socket.emit;
    // Simulates a slow cold connect (cloud TLS): node-redis only proceeds once 'connect' fires.
    const delay = ctl.connectDelay;
    socket.emit = function (event, ...rest) {
      if (event === "connect" && delay > 0) {
        setTimeout(() => emit.call(this, event, ...rest), delay);
        return true;
      }
      // Simulates a stalled reply path: commands reach Redis and run, replies never come back.
      if (event === "data" && ctl.holdReplies) return true;
      return emit.call(this, event, ...rest);
    };
    return socket;
  };
  const openFrom = (mark) => sockets.slice(mark).filter((s) => !s.destroyed).length;
  const resetRedisState = () => { globalThis.__expenseAiRedisState__ = undefined; };
  const { createRedisSubscriber, withRedis } = await import("@/lib/redis");
  const rows = [];

  ctl.connectDelay = 400;
  let mark = sockets.length;
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 100);
  const aborted = await createRedisSubscriber(ac.signal).then(() => "connected", (e) => `rejected ${e?.name}`);
  await sleep(1200);
  rows.push(["redis lifecycle: SSE subscriber aborted mid-connect leaves no open Redis socket once the connect completes",
    aborted.startsWith("rejected") && openFrom(mark) === 0, `${aborted}; open=${openFrom(mark)}`]);

  resetRedisState();
  mark = sockets.length;
  const timedOut = await withRedis((r) => r.ping(), { connectTimeoutMs: 100 }).then(() => "ok", (e) => `rejected timedOut=${e?.timedOut}`);
  await sleep(1200);
  rows.push(["redis lifecycle: a shared client given up on after a connect timeout leaves no open socket once the connect completes",
    timedOut.startsWith("rejected") && openFrom(mark) === 0, `${timedOut}; open=${openFrom(mark)}`]);

  resetRedisState();
  ctl.connectDelay = 0;
  mark = sockets.length;
  const subscription = await createRedisSubscriber();
  const subscriber = subscription.client ?? subscription;
  const closeSubscriber = typeof subscription.close === "function"
    ? () => subscription.close()
    : () => { try { subscription.destroy(); } catch { /* closed */ } };
  // What the realtime stream does when the subscriber starts reconnecting after a dropped socket.
  subscriber.once("reconnecting", closeSubscriber);
  sockets[sockets.length - 1].destroy();
  await sleep(1200);
  rows.push(["redis lifecycle: a subscriber closed on 'reconnecting' (realtime teardown) leaves no replacement socket open",
    openFrom(mark) === 0, `open=${openFrom(mark)}`]);

  resetRedisState();
  const { beginIdempotent } = await import("@/lib/idempotency");
  await withRedis((r) => r.ping());
  const userId = `e2e-rt-coll-${uuid().slice(0, 8)}`;
  const header = `e2e-${uuid()}`;
  const route = "/api/expenses";
  const key = `idem:v1:${userId}:POST:${route}:${createHash("sha256").update(header).digest("hex")}`;
  ctl.holdReplies = true;
  const other = withRedis((r) => r.get(`${userId}:unrelated`)).then(() => "ok", (e) => `timedOut=${e?.timedOut}`);
  await sleep(150);
  const claim = await beginIdempotent(
    new Request(`http://localhost${route}`, { method: "POST", headers: { "Idempotency-Key": header } }), userId, { amount: 10 });
  const otherResult = await other;
  ctl.holdReplies = false;
  // The follow-up runs 6 s later, past the 5 s breaker window.
  await sleep(7000);
  const marker = await withRedis((r) => r.get(key)).catch(() => "unreadable");
  await withRedis((r) => r.del(key)).catch(() => {});
  rows.push(["idempotency: a claim failed by another request's timeout (shared client destroyed) fails open and its pending marker is removed",
    claim.kind === "none" && marker === null, `claim=${claim.kind} other=${otherResult} marker=${String(marker).slice(0, 80)}`]);

  process.stdout.write(`\n__ROWS__${JSON.stringify(rows)}\n`);
  process.exit(0);
}

// Runs src/lib/realtime.ts in a child process with a stand-in Prisma client (prisma.ts reuses
// globalThis.prisma), so DB failures can be injected without touching the shared test DB.
async function streamFailureHarness() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const interval = Number(process.env.REALTIME_REVALIDATE_MS) || 60000;
  const budget = 2 * interval + 2000;
  const dbError = () => Object.assign(new Error("simulated database outage"), { name: "PrismaClientInitializationError" });
  let failFindMany = () => false;
  globalThis.prisma = {
    groupMember: {
      findMany: async () => {
        if (failFindMany()) throw dbError();
        return [];
      },
    },
  };
  const { createRealtimeStream } = await import("@/lib/realtime");

  const drain = async (streamPromise, ms) => {
    let stream;
    try { stream = await streamPromise; } catch (error) { return { text: "", closed: false, threw: String(error?.name ?? error) }; }
    const reader = stream.getReader();
    const dec = new TextDecoder();
    let text = "", closed = false;
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const r = await Promise.race([reader.read(), sleep(deadline - Date.now()).then(() => null)]);
      if (!r) break;
      if (r.done) { closed = true; break; }
      text += dec.decode(r.value, { stream: true });
    }
    if (!closed) await reader.cancel().catch(() => {});
    return { text, closed, threw: null };
  };
  const retriesLater = (res) => /retry: 15000/.test(res.text);
  const show = (res) => `closed=${res.closed} threw=${res.threw} frames=${JSON.stringify(res.text.slice(0, 160))}`;
  const rows = [];

  failFindMany = () => true;
  const atConnect = await drain(createRealtimeStream(`e2e-rt-dbfail-${Date.now()}`), 3000);
  rows.push(["db outage at connect (membership load fails): stream answers the retry-later frame and closes instead of throwing",
    atConnect.threw === null && atConnect.closed && retriesLater(atConnect) && !/event: connected/.test(atConnect.text), show(atConnect)]);

  failFindMany = () => false;
  let reconTicks = 0;
  const [tickRevalidate, tickReconcile, tickRevoked] = await Promise.all([
    drain(createRealtimeStream("e2e-rt-tick-reval", undefined, { revalidate: async () => { throw dbError(); } }), budget),
    // Flips the stand-in to failing on this stream's first tick, so the reconcile right after it fails;
    // the other two streams never reach a tick-time reconcile, and all connect-time reads are done by then.
    drain(createRealtimeStream("e2e-rt-tick-recon", undefined, {
      revalidate: async () => {
        reconTicks++;
        if (reconTicks === 1) failFindMany = () => true;
        return null;
      },
    }), budget),
    drain(createRealtimeStream("e2e-rt-tick-revoked", undefined, { revalidate: async () => "revoked" }), budget),
  ]);
  for (const [label, res] of [["revalidation throws", tickRevalidate], ["membership reconcile throws", tickReconcile]]) {
    rows.push([`db error during a tick (${label}): connected, then closed with the retry-later hint and no reauth`,
      res.closed && /event: connected/.test(res.text) && /event: connected[\s\S]*retry: 15000/.test(res.text) && !/event: reauth/.test(res.text),
      show(res)]);
  }
  rows.push(["auth verdict during a tick (revoked): still closes with reauth, not the retry-later hint (control)",
    tickRevoked.closed && /event: reauth/.test(tickRevoked.text) && !retriesLater(tickRevoked), show(tickRevoked)]);

  process.stdout.write(`\n__ROWS__${JSON.stringify(rows)}\n`);
  process.exit(0);
}

// /api/events must never answer a transient failure with a non-200: EventSource treats that as fatal.
async function scenarioTransientDbFailureAtConnect() {
  const rows = [];
  const user = await makeUser("rt-dbfail");
  const mint = (claims) => encode({
    secret: process.env.NEXTAUTH_SECRET,
    salt: "splitkaro.mobile-access-token",
    maxAge: 600,
    token: { sub: user.id, id: user.id, email: user.email, name: user.tag, provider: "dev", ...claims },
  });
  // Postgres rejects a NUL byte in a text parameter, so these make the user lookup / the session
  // re-check fail with a real database error for this request only.
  const cases = [
    ["user lookup fails with a DB error", await mint({ email: `rt-nul\u0000${RUN}@splitkaro.test` })],
    ["session re-check fails with a DB error", await mint({ sid: `rt-nul\u0000${RUN}` })],
  ];
  for (const [label, bearer] of cases) {
    const s = openStream({ bearer });
    await waitUntil(() => s.closedAt !== null, 15000);
    const retry = s.frames.find((f) => f.retry !== null)?.retry ?? null;
    rows.push([`/api/events when the ${label}: 200 text/event-stream with retry: 15000, then closes (no 500, no reauth)`,
      s.status === 200 && /text\/event-stream/.test(s.contentType ?? "") && retry === 15000 && s.closedAt !== null && !s.has("reauth") && !s.has("connected"),
      `status=${s.status} type=${s.contentType} retry=${retry} events=${s.frames.map((f) => f.event).join(",")}`]);
    s.close();
  }
  const bad = openStream({ bearer: "not-a-token" });
  await waitUntil(() => bad.status !== null || bad.closedAt !== null, 15000);
  rows.push(["/api/events with an invalid bearer token: still 401 (auth failures are not turned into retries)", bad.status === 401, `status=${bad.status}`]);
  bad.close();
  return rows;
}

function runSrcHarness(harness, label) {
  const src = pathToFileURL(path.join(process.cwd(), "src") + path.sep).href;
  const hooks = [
    `const SRC = ${JSON.stringify(src)};`,
    "export async function resolve(specifier, context, next) {",
    // Harnesses inject globalThis.prisma, so the generated client (a directory of CJS) is never loaded.
    "  if (specifier === '@/generated/prisma') return { url: 'data:text/javascript,export class PrismaClient {}', shortCircuit: true };",
    "  if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.ts', SRC).href, context);",
    "  try { return await next(specifier, context); } catch (error) {",
    "    if (error?.code !== 'ERR_MODULE_NOT_FOUND' || specifier.startsWith('.') || specifier.endsWith('.js')) throw error;",
    "    return next(specifier + '.js', context);",
    "  }",
    "}",
  ].join("\n");
  const code = [
    "const { register } = await import('node:module');",
    `register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)});`,
    `await (${harness.toString()})();`,
  ].join("\n");
  const env = { ...process.env, REDIS_URL: process.env.REDIS_URL ?? "redis://127.0.0.1:6399" };
  return new Promise((resolve) => {
    execFile(process.execPath, ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", code],
      { env, timeout: 60000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        const line = stdout.split("\n").find((l) => l.startsWith("__ROWS__"));
        if (line) return resolve(JSON.parse(line.slice("__ROWS__".length)));
        resolve([[`${label} harness runs`, false, String(error?.message ?? "").slice(0, 200) + " " + stderr.slice(-400)]]);
      });
  });
}

const scenarioRedisLifecycle = () => runSrcHarness(redisLifecycleHarness, "redis lifecycle");
const scenarioStreamDbFailures = () => runSrcHarness(streamFailureHarness, "realtime stream db-failure");

export default async function run() {
  check(`REALTIME_REVALIDATE_MS is set for the test (${process.env.REALTIME_REVALIDATE_MS ?? "unset"})`,
    Number(process.env.REALTIME_REVALIDATE_MS) > 0 && Number(process.env.REALTIME_REVALIDATE_MS) <= 10000,
    "the server must run with the same override, or tick-based checks wait far too briefly");
  const scenarios = [
    scenarioRevokeAll, scenarioLogout, scenarioExpiredSessionRow, scenarioUserDeletedBearer, scenarioUserDeletedCookie,
    scenarioUserBecamePlaceholder, () => scenarioExpiry("bearer"), () => scenarioExpiry("cookie"),
    scenarioLostMemberRemoved, scenarioLostMemberAdded, scenarioHealthy, scenarioGroupDeletedApi, scenarioGroupDeletedEvent,
    scenarioRedisLifecycle, scenarioStreamDbFailures, scenarioTransientDbFailureAtConnect,
  ];
  const results = await Promise.allSettled(scenarios.map((fn) => fn()));
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      for (const [name, ok, extra] of result.value) check(name, Boolean(ok), extra ?? "");
    } else {
      check(`realtime scenario #${i + 1} completes without crashing`, false, String(result.reason?.stack ?? result.reason));
    }
  });
}

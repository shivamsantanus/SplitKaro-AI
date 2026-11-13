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

// One shared subscriber per server: PUBLISH answers how many Redis connections receive a channel,
// so 1 with several streams on it (one connection per stream answered one per stream).
async function scenarioSharedSubscriber() {
  const rows = [];
  const users = await Promise.all([1, 2, 3, 4, 5].map((i) => makeUser(`rt-shared-${i}`)));
  const [u1, u2, u3] = users;
  const gid = await createGroup(u1, `rt-shared-${RUN}`);
  const add = await addMembers(u1, gid, [u2, u3]);
  const tokens = [u1.token, u1.token, ...users.slice(1).map((u) => u.token)];
  const owners = [u1, u1, ...users.slice(1)];
  const streams = tokens.map((bearer) => openStream({ bearer }));
  await Promise.all(streams.map((s) => s.connected()));
  rows.push(["shared subscriber: 6 parallel streams of 5 users (two of one user) all connect",
    add.status === 201 && streams.every((s) => s.has("connected")), `add=${add.status} statuses=${streams.map((s) => s.status).join(",")}`]);

  const r = await redis();
  const receivers = async (channel) => r.publish(channel, JSON.stringify({ type: "E2E_COUNT", timestamp: new Date().toISOString() }));
  const userCounts = await Promise.all(users.map((u) => receivers(`user:${u.id}`)));
  rows.push(["shared subscriber: each user channel has exactly 1 Redis subscriber (u1 has two streams on it)",
    userCounts.every((n) => n === 1), `receivers=${userCounts.join(",")}`]);
  const groupCount = await receivers(`group:${gid}`);
  rows.push(["shared subscriber: a group with 4 member streams has exactly 1 Redis subscriber", groupCount === 1, `receivers=${groupCount}`]);

  const nonces = await Promise.all(users.map((u) => publish(`user:${u.id}`, { userId: u.id })));
  const groupNonce = await publish(`group:${gid}`, { groupId: gid });
  await waitUntil(() => streams.every((s, i) => s.got(nonces[users.indexOf(owners[i])])), 3000);
  await sleep(300);
  const leaks = [];
  streams.forEach((s, i) => {
    users.forEach((u, j) => {
      if (s.got(nonces[j]) !== (owners[i] === u)) leaks.push(`stream${i}/user${j + 1}=${s.got(nonces[j])}`);
    });
  });
  rows.push(["shared subscriber: every user event reaches exactly that user's streams (no cross-user leak)", leaks.length === 0, leaks.join(" ")]);
  await waitUntil(() => streams.slice(0, 4).every((s) => s.got(groupNonce)), 3000);
  const groupHits = streams.map((s) => s.got(groupNonce));
  rows.push(["shared subscriber: a group event reaches the 4 member streams and not the 2 non-members",
    groupHits.join(",") === "true,true,true,true,false,false", `hits=${groupHits.join(",")}`]);

  streams[0].close();
  await sleep(300);
  rows.push(["shared subscriber: closing one of u1's two streams keeps the channel subscribed for the other",
    (await deliveredWithin(streams[1], `user:${u1.id}`, { userId: u1.id })) && (await receivers(`user:${u1.id}`)) === 1]);

  streams.forEach((s) => s.close());
  const counts = await receiversDrained([...users.map((u) => `user:${u.id}`), `group:${gid}`]);
  rows.push(["shared subscriber: after every stream closes, all 6 channels are unsubscribed in Redis (0 receivers)",
    counts.every((n) => n === 0), `receivers=${counts.join(",")}`]);
  return rows;
}

// UNSUBSCRIBE runs in the background after a stream closes, so this polls PUBLISH's receiver count.
async function receiversDrained(channels, ms = 3000) {
  const r = await redis();
  const end = Date.now() + ms;
  for (;;) {
    const counts = await Promise.all(channels.map((channel) =>
      r.publish(channel, JSON.stringify({ type: "E2E_COUNT", timestamp: new Date().toISOString() }))));
    if (counts.every((n) => n === 0) || Date.now() > end) return counts;
    await sleep(100);
  }
}

// A stream closing (UNSUBSCRIBE on the way) while another stream of the same user subscribes.
async function scenarioSameChannelChurn() {
  const rows = [];
  const user = await makeUser("rt-churn");
  let previous = openStream({ bearer: user.token });
  await previous.connected();
  const failures = [];
  for (let round = 1; round <= 8; round++) {
    const next = openStream({ bearer: user.token });
    // Closes the old stream while the new one is connecting, at a varying offset.
    await sleep(round * 7);
    previous.close();
    await next.connected();
    if (!next.has("connected")) { failures.push(`round ${round}: not connected`); previous = next; continue; }
    if (!(await deliveredWithin(next, `user:${user.id}`, { userId: user.id }, 2000))) failures.push(`round ${round}: deaf`);
    previous = next;
  }
  rows.push(["same-channel churn: 8 rounds of close-old/open-new for one user, the new stream always connects and receives",
    failures.length === 0, failures.join("; ")]);
  const burst = Array.from({ length: 6 }, () => openStream({ bearer: user.token }));
  await sleep(40);
  burst.slice(0, 3).forEach((s) => s.close());
  await Promise.all(burst.slice(3).map((s) => s.connected()));
  const nonce = await publish(`user:${user.id}`, { userId: user.id });
  const live = [previous, ...burst.slice(3)];
  rows.push(["same-channel churn: 6 parallel opens with 3 aborted mid-connect, the 4 open streams all receive",
    await waitUntil(() => live.every((s) => s.got(nonce)), 3000), `got=${live.map((s) => s.got(nonce)).join(",")}`]);
  live.forEach((s) => s.close());
  burst.slice(0, 3).forEach((s) => s.close());
  const [count] = await receiversDrained([`user:${user.id}`]);
  rows.push(["same-channel churn: once all are closed the user channel has 0 Redis subscribers", count === 0, `receivers=${count}`]);
  return rows;
}

// Runs src/lib/realtime.ts in a child process (stand-in Prisma, real dev-redis, node:net patched to
// delay, drop or cut the subscriber's socket), so the shared subscriber's races are deterministic.
async function sharedSubscriberHarness() {
  const net = (await import("node:net")).default;
  const { randomUUID: uuid } = await import("node:crypto");
  const port = Number(new URL(process.env.REDIS_URL).port || 6379);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitUntil = async (fn, ms, step = 25) => {
    const end = Date.now() + ms;
    for (;;) {
      if (await fn()) return true;
      if (Date.now() >= end) return false;
      await sleep(step);
    }
  };
  const ctl = { delayMs: 0, drop: false, attempts: new Map() };
  const sockets = [];
  const createConnection = net.createConnection;
  net.createConnection = function (...args) {
    const socket = createConnection.apply(this, args);
    const p = Number(args[0]?.port);
    ctl.attempts.set(p, (ctl.attempts.get(p) ?? 0) + 1);
    if (p !== port) return socket;
    sockets.push(socket);
    const emit = socket.emit;
    socket.emit = function (event, ...rest) {
      if (event === "data" && socket.__managed && ctl.drop) return true;
      if (event === "data" && socket.__managed && ctl.delayMs > 0) {
        setTimeout(() => emit.call(this, event, ...rest), ctl.delayMs);
        return true;
      }
      return emit.call(this, event, ...rest);
    };
    return socket;
  };
  const memberships = new Map();
  globalThis.prisma = {
    groupMember: { findMany: async ({ where }) => (memberships.get(where.userId) ?? []).map((groupId) => ({ groupId })) },
  };
  const { createRealtimeStream, realtimeSubscriberStats } = await import("@/lib/realtime");
  const { withRedis } = await import("@/lib/redis");
  const stats = () => realtimeSubscriberStats();
  const publish = async (channel) => {
    const nonce = uuid();
    const receivers = await withRedis((r) => r.publish(channel, JSON.stringify({ type: "E2E_PROBE", nonce, timestamp: new Date().toISOString() })));
    return { nonce, receivers };
  };
  const open = async (userId, signal) => {
    const s = { text: "", closed: false };
    const stream = await createRealtimeStream(userId, signal);
    const reader = stream.getReader();
    s.close = () => reader.cancel().catch(() => {});
    (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const r = await reader.read().catch(() => ({ done: true }));
        if (r.done) break;
        s.text += dec.decode(r.value, { stream: true });
      }
      s.closed = true;
    })();
    s.connected = () => waitUntil(() => /event: connected/.test(s.text) || s.closed, 5000);
    s.isConnected = () => /event: connected/.test(s.text);
    s.got = (nonce) => s.text.includes(nonce);
    return s;
  };
  const subscriberSocket = () => sockets.filter((s) => s.__managed && !s.destroyed);
  const rows = [];
  const id = () => `e2e-rt-hub-${uuid().slice(0, 8)}`;

  await withRedis((r) => r.ping());
  // Everything created from here on is the subscriber (the publisher above already exists).
  const mark = sockets.length;
  const markSubscriber = () => { for (const s of sockets.slice(mark)) s.__managed = true; };

  const users = Array.from({ length: 8 }, id);
  const gA = id();
  memberships.set(users[0], [gA]);
  memberships.set(users[1], [gA]);
  const streams = await Promise.all(users.map((u) => open(u)));
  markSubscriber();
  await Promise.all(streams.map((s) => s.connected()));
  let st = stats();
  rows.push(["shared subscriber (in-process): 8 streams opened at once on a cold process share 1 Redis connection",
    streams.every((s) => s.isConnected()) && sockets.length - mark === 1 && st.streams === 8,
    `sockets=${sockets.length - mark} stats=${JSON.stringify(st)}`]);
  rows.push(["shared subscriber (in-process): channels ref-counted (9 channels, 10 listeners, all subscribed)",
    st.channels === 9 && st.listeners === 10 && st.subscribedChannels === 9, JSON.stringify(st)]);

  const p3 = await publish(`user:${users[3]}`);
  const pA = await publish(`group:${gA}`);
  await waitUntil(() => streams[3].got(p3.nonce) && streams[0].got(pA.nonce) && streams[1].got(pA.nonce), 2000);
  await sleep(200);
  const wrong = streams.map((s, i) => [s.got(p3.nonce) !== (i === 3), s.got(pA.nonce) !== (i < 2)]).flat().filter(Boolean).length;
  rows.push(["shared subscriber (in-process): a user event and a group event reach exactly the subscribed streams",
    wrong === 0 && p3.receivers === 1 && pA.receivers === 1, `wrong=${wrong} receivers=${p3.receivers},${pA.receivers}`]);

  // An UNSUBSCRIBE in flight (replies delayed 250 ms) when another stream of the same user subscribes.
  ctl.delayMs = 250;
  streams[2].close();
  await sleep(20);
  const inFlight = stats().pendingOps;
  const again = await open(users[2]);
  await again.connected();
  ctl.delayMs = 0;
  const pAgain = await publish(`user:${users[2]}`);
  rows.push(["race: a stream subscribing while the last listener's UNSUBSCRIBE is in flight is not left deaf",
    inFlight >= 1 && again.isConnected() && (await waitUntil(() => again.got(pAgain.nonce), 2000)) && pAgain.receivers === 1,
    `pendingOpsDuringUnsub=${inFlight} receivers=${pAgain.receivers}`]);

  // A stream aborted while its SUBSCRIBE is still waiting for the reply.
  ctl.delayMs = 250;
  const lone = id();
  const ac = new AbortController();
  const abortedStream = await open(lone, ac.signal);
  await sleep(60);
  const pendingDuringSub = stats().pendingOps;
  ac.abort();
  abortedStream.close();
  ctl.delayMs = 0;
  await sleep(800);
  const pLone = await publish(`user:${lone}`);
  st = stats();
  rows.push(["race: a stream aborted mid-SUBSCRIBE closes, and its channel is unsubscribed once the reply lands",
    pendingDuringSub >= 1 && abortedStream.closed && !abortedStream.isConnected() && pLone.receivers === 0 && st.pendingOps === 0,
    `pending=${pendingDuringSub} closed=${abortedStream.closed} receivers=${pLone.receivers} stats=${JSON.stringify(st)}`]);

  // Same channel, many streams opening and closing at once.
  const churnUser = id();
  const churn = await Promise.all(Array.from({ length: 10 }, () => open(churnUser)));
  churn.slice(0, 5).forEach((s) => s.close());
  const more = await Promise.all(Array.from({ length: 5 }, () => open(churnUser)));
  const liveChurn = [...churn.slice(5), ...more];
  await Promise.all(liveChurn.map((s) => s.connected()));
  const pChurn = await publish(`user:${churnUser}`);
  rows.push(["race: 10 streams of one user open, 5 close while 5 more open: all 10 live ones receive, 1 Redis receiver",
    (await waitUntil(() => liveChurn.every((s) => s.got(pChurn.nonce)), 2000)) && pChurn.receivers === 1,
    `got=${liveChurn.filter((s) => s.got(pChurn.nonce)).length}/10 receivers=${pChurn.receivers}`]);
  liveChurn.forEach((s) => s.close());

  // A SUBSCRIBE whose reply never comes: the shared connection is stalled for everyone.
  const before = [...streams, again].filter((s) => !s.closed);
  ctl.drop = true;
  const t0 = Date.now();
  const stalled = await open(id());
  await waitUntil(() => stalled.closed, 5000);
  const stalledMs = Date.now() - t0;
  await waitUntil(() => before.every((s) => s.closed), 2000);
  ctl.drop = false;
  st = stats();
  rows.push(["subscribe timeout: the new stream answers retry: 15000 and closes within ~2 s, without connected",
    stalled.closed && /retry: 15000/.test(stalled.text) && !stalled.isConnected() && stalledMs < 4000, `ms=${stalledMs} text=${JSON.stringify(stalled.text.slice(0, 80))}`]);
  rows.push(["subscribe timeout: the stalled shared connection is dropped and every attached stream ends",
    before.every((s) => s.closed) && !st.connected && subscriberSocket().length === 0,
    `closed=${before.filter((s) => s.closed).length}/${before.length} stats=${JSON.stringify(st)} open=${subscriberSocket().length}`]);

  // The next stream builds a fresh, healthy connection.
  const freshMark = sockets.length;
  const fresh = await Promise.all([id(), id(), id()].map((u) => open(u)));
  for (const s of sockets.slice(freshMark)) s.__managed = true;
  await Promise.all(fresh.map((s) => s.connected()));
  rows.push(["after a timeout: 3 new streams connect over 1 new connection",
    fresh.every((s) => s.isConnected()) && sockets.length - freshMark === 1, `sockets=${sockets.length - freshMark}`]);

  // The connection drops mid-stream: every stream ends (events meanwhile would be lost), no retry storm.
  subscriberSocket().forEach((s) => s.destroy());
  await waitUntil(() => fresh.every((s) => s.closed), 2000);
  await sleep(800);
  // Counts every socket since the fresh connect, so a node-redis reconnect attempt would show up too.
  const leftOpen = sockets.slice(freshMark).filter((s) => !s.destroyed).length;
  rows.push(["connection lost mid-stream: all 3 streams end, and no replacement subscriber socket is left open",
    fresh.every((s) => s.closed) && leftOpen === 0 && !stats().connected,
    `closed=${fresh.filter((s) => s.closed).length}/3 open=${leftOpen} replacementAttempts=${sockets.length - freshMark - 1}`]);
  const afterMark = sockets.length;
  const afterUser = id();
  const after = await open(afterUser);
  for (const s of sockets.slice(afterMark)) s.__managed = true;
  await after.connected();
  const pAfter = await publish(`user:${afterUser}`);
  rows.push(["connection lost mid-stream: the next stream connects on a new connection and receives",
    after.isConnected() && sockets.length - afterMark === 1 && (await waitUntil(() => after.got(pAfter.nonce), 2000)),
    `sockets=${sockets.length - afterMark}`]);
  after.close();
  [...streams, again].forEach((s) => s.close());

  await waitUntil(() => { const s = stats(); return s.streams === 0 && s.channels === 0 && s.listeners === 0 && s.pendingOps === 0; }, 3000);
  st = stats();
  rows.push(["no leaks: after every stream closes the listener maps are empty (0 streams, channels, listeners, pending ops), connection kept",
    st.connected && st.streams === 0 && st.channels === 0 && st.listeners === 0 && st.pendingOps === 0, JSON.stringify(st)]);
  // REALTIME_SUBSCRIBER_IDLE_MS is 1500 in this child.
  await waitUntil(() => !stats().connected && subscriberSocket().length === 0, 4000);
  rows.push(["idle: the shared connection closes itself once no stream has used it for the idle period",
    !stats().connected && subscriberSocket().length === 0, `stats=${JSON.stringify(stats())} open=${subscriberSocket().length}`]);

  // Half-open shared connection: isReady stays true but nothing comes back. A second stream of a user whose
  // channel is already held needs no SUBSCRIBE, so only the ping on a quiet connection (1000 ms here) catches it.
  const halfMark = sockets.length;
  const halfUser = id();
  const holder = await open(halfUser);
  for (const s of sockets.slice(halfMark)) s.__managed = true;
  await holder.connected();
  ctl.drop = true;
  await sleep(1300);
  const tHalf = Date.now();
  const rejoin = await open(halfUser);
  await rejoin.connected();
  const halfMs = Date.now() - tHalf;
  ctl.drop = false;
  const pHalf = await publish(`user:${halfUser}`);
  rows.push(["half-open connection: a stream reusing a quiet connection pings it, drops the dead one and connects on a new one",
    rejoin.isConnected() && holder.closed && sockets.length - halfMark === 2 && halfMs < 5000,
    `ms=${halfMs} holderClosed=${holder.closed} sockets=${sockets.length - halfMark}`]);
  rows.push(["half-open connection: the reconnected stream receives its events (not deaf)",
    (await waitUntil(() => rejoin.got(pHalf.nonce), 2000)) && pHalf.receivers === 1, `receivers=${pHalf.receivers}`]);
  rejoin.close();
  holder.close();
  await waitUntil(() => stats().streams === 0, 3000);
  // The redis-down checks below need a cold start: a live shared connection would just be reused.
  await waitUntil(() => !stats().connected && subscriberSocket().length === 0, 4000);

  // Redis unreachable at stream start: one shared connect for every waiting stream, then a short cool-down.
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const deadPort = probe.address().port;
  await new Promise((r) => probe.close(r));
  const realUrl = process.env.REDIS_URL;
  process.env.REDIS_URL = `redis://127.0.0.1:${deadPort}`;
  const down = await Promise.all(Array.from({ length: 10 }, () => open(id())));
  await waitUntil(() => down.every((s) => s.closed), 5000);
  const attempts = ctl.attempts.get(deadPort) ?? 0;
  const tCool = Date.now();
  const cooled = await open(id());
  await waitUntil(() => cooled.closed, 2000);
  const coolMs = Date.now() - tCool;
  const attemptsAfter = ctl.attempts.get(deadPort) ?? 0;
  rows.push(["redis down at start: 10 concurrent streams all answer retry: 15000 and close (no connected)",
    down.every((s) => s.closed && /retry: 15000/.test(s.text) && !s.isConnected()), `closed=${down.filter((s) => s.closed).length}/10`]);
  rows.push(["redis down at start: the 10 streams share one connect (its own retries only, not one connect per stream)",
    attempts >= 1 && attempts < 10, `attempts=${attempts}`]);
  rows.push(["redis down at start: right after a failed connect a stream answers retry-later at once without dialling again",
    cooled.closed && /retry: 15000/.test(cooled.text) && coolMs < 500 && attemptsAfter === attempts, `ms=${coolMs} newAttempts=${attemptsAfter - attempts}`]);
  process.env.REDIS_URL = realUrl;
  await sleep(1200);
  const back = await open(id());
  await back.connected();
  rows.push(["redis back: after the cool-down the next stream connects", back.isConnected()]);
  back.close();

  process.stdout.write(`\n__ROWS__${JSON.stringify(rows)}\n`);
  process.exit(0);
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

function runSrcHarness(harness, label, extraEnv = {}) {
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
  const env = { ...process.env, REDIS_URL: process.env.REDIS_URL ?? "redis://127.0.0.1:6399", ...extraEnv };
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
const scenarioSharedSubscriberHarness = () =>
  runSrcHarness(sharedSubscriberHarness, "shared subscriber", { REALTIME_SUBSCRIBER_IDLE_MS: "1500", REALTIME_SUBSCRIBER_CHECK_MS: "1000" });

export default async function run() {
  check(`REALTIME_REVALIDATE_MS is set for the test (${process.env.REALTIME_REVALIDATE_MS ?? "unset"})`,
    Number(process.env.REALTIME_REVALIDATE_MS) > 0 && Number(process.env.REALTIME_REVALIDATE_MS) <= 10000,
    "the server must run with the same override, or tick-based checks wait far too briefly");
  const scenarios = [
    scenarioRevokeAll, scenarioLogout, scenarioExpiredSessionRow, scenarioUserDeletedBearer, scenarioUserDeletedCookie,
    scenarioUserBecamePlaceholder, () => scenarioExpiry("bearer"), () => scenarioExpiry("cookie"),
    scenarioLostMemberRemoved, scenarioLostMemberAdded, scenarioHealthy, scenarioGroupDeletedApi, scenarioGroupDeletedEvent,
    scenarioRedisLifecycle, scenarioStreamDbFailures, scenarioTransientDbFailureAtConnect,
    scenarioSharedSubscriber, scenarioSameChannelChurn, scenarioSharedSubscriberHarness,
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

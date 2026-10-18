// Shared helpers for scripts/e2e-security.mjs. Writes data, so it must only ever run
// against a throwaway local Postgres and the scripts/dev-redis.mjs stand-in, never live data.
// Recipe: docs/native-app/PHASES.md -> "Local test database".
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(process.cwd() + "/package.json");
require("dotenv").config({ quiet: true });
const { encode } = require("next-auth/jwt");
const { createClient } = require("redis");

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
export const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const PG_PORT = process.env.E2E_PG_PORT ?? "55432";
const PSQL = `psql -h localhost -p ${PG_PORT} -U postgres -d splitkaro_test -tAc`;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Every user and group a run creates carries this tag, so runs never collide and
// leftovers are easy to spot.
export const RUN = randomUUID().slice(0, 8);
// The auth limit is 30/min per x-forwarded-for; each run gets its own bucket.
const RUN_CLIENT_IP = `e2e-sec-${RUN}`;

let pass = 0, fail = 0, section = "";
const failures = [];
export const setSection = (name) => { section = name; console.log(`\n## ${name}`); };
export const check = (name, ok, extra = "") => {
  if (ok) pass++;
  else { fail++; failures.push(`[${section}] ${name}`); }
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -- " + extra : ""}`);
  return ok;
};
export const summary = () => ({ pass, fail, failures });

// Prisma stores timestamp(3) in UTC; the local cluster's session TZ is IST.
export const sql = (q) =>
  execSync(`${PSQL} "${q.replaceAll("now()", "(now() at time zone 'utc')").replace(/"/g, '\\"')}"`).toString().trim();
export const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

export async function call(path, { method = "GET", body, rawBody, bearer, cookie, headers = {} } = {}) {
  const h = { "X-Forwarded-For": RUN_CLIENT_IP, ...headers };
  if (body !== undefined || rawBody !== undefined) h["Content-Type"] ??= "application/json";
  if (bearer !== undefined) h.Authorization = `Bearer ${bearer}`;
  if (cookie) h.Cookie = cookie;
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

const DEV_PASSWORD = () => process.env.DEV_LOGIN_PASSWORD ?? "password";
let loginCount = 0;

// Dev login creates a missing user (named after the email local part) and returns tokens.
export async function makeUser(tag, { name, upiId } = {}) {
  const email = `sec-${tag}-${RUN}@splitkaro.test`.toLowerCase();
  // A full run creates more users than one auth bucket allows per minute.
  const res = await call("/api/mobile/auth/dev", {
    method: "POST",
    body: { email, password: DEV_PASSWORD() },
    headers: { "X-Forwarded-For": `e2e-sec-${RUN}-${++loginCount}` },
  });
  if (res.status !== 200) throw new Error(`dev login for ${tag} failed: ${res.status} ${res.text.slice(0, 200)}`);
  const id = res.json.user.id;
  if (name !== undefined) sql(`update "User" set name = ${name === null ? "null" : q(name)} where id = ${q(id)}`);
  if (upiId !== undefined) sql(`update "User" set "upiId" = ${upiId === null ? "null" : q(upiId)} where id = ${q(id)}`);
  return { id, email, token: res.json.accessToken, refreshToken: res.json.refreshToken, tag };
}

// A web (cookie) session for pages and cookie-only routes. Tagged dev-credentials like
// scripts/mint-test-session.mjs, so only a dev-login-enabled server accepts it.
export async function webCookie(user, extra = {}) {
  const token = await encode({
    secret: process.env.NEXTAUTH_SECRET,
    maxAge: 60 * 60,
    token: { sub: user.id, id: user.id, email: user.email, name: user.name ?? user.tag, provider: "dev-credentials", ...extra },
  });
  const cookieName = (process.env.NEXTAUTH_URL ?? "").startsWith("https://")
    ? "__Secure-next-auth.session-token"
    : "next-auth.session-token";
  return `${cookieName}=${token}`;
}

export async function createGroup(owner, name = `sec-group-${RUN}`) {
  const res = await call("/api/groups", { method: "POST", bearer: owner.token, body: { name } });
  if (res.status !== 201 && res.status !== 200) throw new Error(`create group failed: ${res.status} ${res.text.slice(0, 200)}`);
  return res.json.id ?? res.json.group?.id;
}

export async function addMembers(adder, groupId, users) {
  return call(`/api/groups/${groupId}/members`, {
    method: "POST", bearer: adder.token, body: { emails: users.map((u) => u.email) },
  });
}

let redisClient;
export async function redis() {
  const url = process.env.REDIS_URL ?? "";
  let host = "";
  try { host = new URL(url).hostname; } catch {}
  if (!LOCAL_HOSTS.has(host)) throw new Error(`REDIS_URL host "${host || "unset"}" is not local; refusing.`);
  if (!redisClient) {
    redisClient = createClient({ url });
    redisClient.on("error", () => {});
    await redisClient.connect();
  }
  return redisClient;
}

export async function closeRedis() {
  if (redisClient) await redisClient.quit().catch(() => {});
}

// Refuses to write anything unless the server and this script share the local test DB.
export async function assertLocalTestServer() {
  for (let i = 0; i < 90; i++) {
    try { await fetch(BASE + "/api/me"); break; } catch { await new Promise((r) => setTimeout(r, 2000)); }
  }
  if ((await call("/api/mobile/auth/dev", { method: "POST", body: {} })).status === 404) {
    throw new Error(`dev login is off on ${BASE}. Start the server with ALLOW_DEV_LOGIN=1 and a local DATABASE_URL.`);
  }
  const markerId = randomUUID();
  const markerEmail = `e2e-sec-marker-${markerId}@splitkaro.test`;
  sql(`insert into "User" (id, email, name, "updatedAt") values ('${markerId}', '${markerEmail}', 'marker', now())`);
  const bearer = await encode({
    secret: process.env.NEXTAUTH_SECRET,
    salt: "splitkaro.mobile-access-token",
    maxAge: 60,
    token: { sub: markerId, id: markerId, email: markerEmail, name: "marker", provider: "dev" },
  });
  const probe = await call("/api/me", { bearer });
  sql(`delete from "User" where id = '${markerId}'`);
  if (probe.status !== 200 || probe.json?.id !== markerId) {
    throw new Error(`the server at ${BASE} is not using the local test DB on port ${PG_PORT} (probe ${probe.status}).`);
  }
  await redis();
}

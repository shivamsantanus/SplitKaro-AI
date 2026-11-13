// End-to-end check of mobile token auth. Writes data, so it must only ever run
// against a throwaway local Postgres, never the live Supabase DB.
// Recipe: docs/native-app/PHASES.md -> "Local test database".
// Usage (from expense-ai/): node scripts/e2e-mobile-auth.mjs
// (server on http://localhost:3100; set E2E_BASE_URL for an --experimental-https one)
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(process.cwd() + "/package.json");
require("dotenv").config({ quiet: true });
const { encode } = require("next-auth/jwt");

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const PG_PORT = process.env.E2E_PG_PORT ?? "55432";
const PSQL = `psql -h localhost -p ${PG_PORT} -U postgres -d splitkaro_test -tAc`;

let pass = 0, fail = 0;
const check = (name, ok, extra = "") => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -- " + extra : ""}`);
};
// Prisma stores timestamp(3) in UTC; the local cluster's session TZ is IST.
const sql = (q) =>
  execSync(`${PSQL} "${q.replaceAll("now()", "(now() at time zone 'utc')").replace(/"/g, '\\"')}"`).toString().trim();

// The auth limit is 30/min per x-forwarded-for, and one run makes ~20 dev logins,
// so each run gets its own bucket or back-to-back runs fail with 429.
const RUN_CLIENT_IP = `e2e-${randomUUID()}`;

async function call(path, { method = "POST", body, bearer, cookie } = {}) {
  const headers = { "Content-Type": "application/json", "X-Forwarded-For": RUN_CLIENT_IP };
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const devLogin = (email, extra = {}) =>
  call("/api/mobile/auth/dev", { body: { email, password: process.env.DEV_LOGIN_PASSWORD ?? "password", ...extra } });
const refresh = (refreshToken) => call("/api/mobile/auth/refresh", { body: { refreshToken } });
const rowCount = (where) => Number(sql(`select count(*) from "MobileSession" where ${where}`));

for (let i = 0; i < 90; i++) {
  try { await fetch(BASE + "/api/me"); break; } catch { await new Promise((r) => setTimeout(r, 2000)); }
}

// Checked before the marker probe, whose dev-provider token is also rejected when dev
// login is off. An empty body gets a 400 before the route touches the DB.
if ((await call("/api/mobile/auth/dev", { body: {} })).status === 404) {
  console.error(`ABORT: dev login is off on ${BASE}. Start the server with ALLOW_DEV_LOGIN=1 and a local DATABASE_URL.`);
  process.exit(1);
}

// Safety probe before any write through the server: a marker user that exists
// only in the local DB must be visible to the server, else it is on another DB.
const markerId = randomUUID();
const markerEmail = `e2e-marker-${markerId}@splitkaro.test`;
sql(`insert into "User" (id, email, name, "updatedAt") values ('${markerId}', '${markerEmail}', 'marker', now())`);
const markerBearer = await encode({
  secret: process.env.NEXTAUTH_SECRET,
  salt: "splitkaro.mobile-access-token",
  maxAge: 60,
  token: { sub: markerId, id: markerId, email: markerEmail, name: "marker", provider: "dev" },
});
const probe = await call("/api/me", { method: "GET", bearer: markerBearer });
sql(`delete from "User" where id = '${markerId}'`);
if (probe.status !== 200 || probe.json?.id !== markerId) {
  console.error(`ABORT: the server at ${BASE} is not using the local test DB on port ${PG_PORT} (probe ${probe.status}).`);
  process.exit(1);
}

sql(`delete from "MobileSession"`);
sql(`delete from "User" where email = 'cascade-check@splitkaro.test'`);

// 1. login + use
sql(`update "User" set name = 'Kabir Custom' where email = 'kabir@splitkaro.test'`);
const login = await devLogin("kabir@splitkaro.test", { platform: "android", deviceName: "  Pixel 8  " });
check("dev login returns tokens", login.status === 200 && login.json?.accessToken && login.json?.refreshToken, String(login.status));
check("dev login keeps an existing user's name", sql(`select name from "User" where email = 'kabir@splitkaro.test'`) === "Kabir Custom");
sql(`update "User" set name = 'kabir' where email = 'kabir@splitkaro.test'`);
const R1 = login.json.refreshToken;
check("row stored with provider=dev, trimmed device, hash not raw token",
  sql(`select provider||'|'||platform||'|'||"deviceName" from "MobileSession" where "refreshTokenHash" <> '${R1}' limit 1`) === "dev|android|Pixel 8"
  && rowCount(`"refreshTokenHash" = '${R1}'`) === 0);
const me = await call("/api/me", { method: "GET", bearer: login.json.accessToken });
check("access token works on /api/me", me.status === 200 && me.json?.email === "kabir@splitkaro.test");

// 2. rotation + grace retry
const r2 = await refresh(R1);
check("refresh R1 -> 200", r2.status === 200 && r2.json?.refreshToken !== R1, String(r2.status));
const R2 = r2.json.refreshToken;
const retry = await refresh(R1);
check("retry with R1 inside grace returns same R2 (lost response)", retry.status === 200 && retry.json?.refreshToken === R2);
check("grace retry did not rotate again", rowCount(`"rotatedAt" is not null`) === 1);

// 3. parallel refreshes with the same token
const [p1, p2, p3] = await Promise.all([refresh(R2), refresh(R2), refresh(R2)]);
const R3 = p1.json?.refreshToken;
check("3 parallel refreshes all 200 with identical R3",
  [p1, p2, p3].every((r) => r.status === 200 && r.json?.refreshToken === R3), [p1, p2, p3].map((r) => r.status).join(","));
check("R3 is usable", (await call("/api/me", { method: "GET", bearer: p2.json.accessToken })).status === 200);

// 4. previous token: honoured inside the 5-minute grace, reuse after it kills the session
sql(`update "MobileSession" set "rotatedAt" = now() - interval '4 minutes' where "previousRefreshTokenHash" is not null`);
const late = await refresh(R2);
check("replay R2 at 4 min (inside grace) -> same R3", late.status === 200 && late.json?.refreshToken === R3, String(late.status));
sql(`update "MobileSession" set "rotatedAt" = now() - interval '6 minutes' where "previousRefreshTokenHash" is not null`);
const replay = await refresh(R2);
check("replay R2 at 6 min (after grace) -> 401", replay.status === 401, String(replay.status));
check("...and session row deleted", rowCount("true") === 0);
check("...so current R3 is dead too", (await refresh(R3)).status === 401);
check("very old R1 -> 401", (await refresh(R1)).status === 401);

// 4b. thief rotates twice, then the victim's older token must still trip reuse detection
const t = await devLogin("kabir@splitkaro.test");
const T1 = t.json.refreshToken;
const T2 = (await refresh(T1)).json.refreshToken;
const T3 = (await refresh(T2)).json.refreshToken;
const T4 = (await refresh(T3)).json.refreshToken;
check("token format is <sessionId>.<secret>", /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(T4));
const victim = await refresh(T1);
check("3-generation-old token -> 401", victim.status === 401, String(victim.status));
check("...and the thief's session is revoked", rowCount("true") === 0 && (await refresh(T4)).status === 401);

// 4c. a forged token with a real session id must not revoke anything
const f = await devLogin("kabir@splitkaro.test");
const sessionId = f.json.refreshToken.split(".")[0];
const forged = `${sessionId}.${"A".repeat(43)}`;
check("forged token with real session id -> 401", (await refresh(forged)).status === 401);
check("forged logout -> 204", (await call("/api/mobile/auth/logout", { body: { refreshToken: forged } })).status === 204);
check("...and the real session survives both", (await refresh(f.json.refreshToken)).status === 200);
check("unknown session id -> 401", (await refresh(`00000000-0000-4000-8000-000000000000.${"A".repeat(43)}`)).status === 401);
sql(`delete from "MobileSession"`);

// 4d. logout with a token several generations old still signs the session out
const g = await devLogin("kabir@splitkaro.test");
const G1 = g.json.refreshToken;
const G2 = (await refresh(G1)).json.refreshToken;
const G3 = (await refresh(G2)).json.refreshToken;
check("logout with 2-generation-old token -> 204", (await call("/api/mobile/auth/logout", { body: { refreshToken: G1 } })).status === 204);
check("...revokes the session", rowCount("true") === 0 && (await refresh(G3)).status === 401);

// 5. logout
const l2 = await devLogin("kabir@splitkaro.test");
const out = await call("/api/mobile/auth/logout", { body: { refreshToken: l2.json.refreshToken } });
check("logout -> 204", out.status === 204, String(out.status));
check("refresh after logout -> 401", (await refresh(l2.json.refreshToken)).status === 401);
check("logout again (idempotent) -> 204", (await call("/api/mobile/auth/logout", { body: { refreshToken: l2.json.refreshToken } })).status === 204);

// 6. logout with stale token after a lost refresh response
const l3 = await devLogin("kabir@splitkaro.test");
const l3r = await refresh(l3.json.refreshToken);
await call("/api/mobile/auth/logout", { body: { refreshToken: l3.json.refreshToken } });
check("logout with pre-rotation token revokes the session", (await refresh(l3r.json.refreshToken)).status === 401);

// 7. expiry
const l4 = await devLogin("kabir@splitkaro.test");
sql(`update "MobileSession" set "expiresAt" = now() - interval '1 second'`);
check("expired session -> 401", (await refresh(l4.json.refreshToken)).status === 401);
check("...expired row removed", rowCount("true") === 0);

// 8. absolute cap: sliding refresh cannot pass createdAt + 180d
const l5 = await devLogin("kabir@splitkaro.test");
sql(`update "MobileSession" set "createdAt" = now() - interval '179 days 23 hours'`);
const capped = await refresh(l5.json.refreshToken);
const left = new Date(capped.json?.refreshTokenExpiresAt).getTime() - Date.now();
check("refresh near absolute cap expires within ~1h, not +30d", capped.status === 200 && left > 0 && left < 61 * 60 * 1000, `${Math.round(left / 60000)} min`);

// 9. login prunes the user's expired rows
sql(`update "MobileSession" set "expiresAt" = now() - interval '1 day'`);
await devLogin("kabir@splitkaro.test");
check("new login prunes expired rows", rowCount(`"expiresAt" < now()`) === 0 && rowCount("true") === 1);

// 10. sign out of all devices
const dA = await devLogin("kabir@splitkaro.test");
const dB = await devLogin("kabir@splitkaro.test");
const other = await devLogin("aarav@splitkaro.test");
check("revoke-all without auth -> 401", (await call("/api/mobile/auth/sessions", { method: "DELETE" })).status === 401);
const all = await call("/api/mobile/auth/sessions", { method: "DELETE", bearer: dA.json.accessToken });
check("revoke-all -> 200 with count", all.status === 200 && all.json?.revoked === 3, JSON.stringify(all.json));
check("device B refresh now 401", (await refresh(dB.json.refreshToken)).status === 401);
check("other user's session untouched", (await refresh(other.json.refreshToken)).status === 200);

// 11. user deletion cascades
const solo = await devLogin("cascade-check@splitkaro.test");
sql(`delete from "User" where email = 'cascade-check@splitkaro.test'`);
check("deleted user's session is gone", (await refresh(solo.json.refreshToken)).status === 401);
check("deleted user's access token -> 401 not data", (await call("/api/me", { method: "GET", bearer: solo.json.accessToken })).status === 401);

// 12. bearer header edge cases
const kabirId = sql(`select id from "User" where email = 'kabir@splitkaro.test'`);
const webCookieValue = await encode({ secret: process.env.NEXTAUTH_SECRET, maxAge: 900, token: { sub: kabirId, id: kabirId, email: "kabir@splitkaro.test", name: "kabir" } });
const cookie = `__Secure-next-auth.session-token=${webCookieValue}`;
check("cookie-only web session still works", (await call("/api/me", { method: "GET", cookie })).status === 200);
check("empty 'Bearer ' + valid cookie -> 401 (no fallback)", (await call("/api/me", { method: "GET", bearer: "", cookie })).status === 401);
check("garbage bearer + valid cookie -> 401", (await call("/api/me", { method: "GET", bearer: "junk", cookie })).status === 401);

// 13. input validation
check("refresh unknown token -> 401", (await refresh("not-a-real-token")).status === 401);
check("refresh non-string token -> 400", (await call("/api/mobile/auth/refresh", { body: { refreshToken: 42 } })).status === 400);
check("dev login non-email -> 401", (await devLogin("no-at-sign")).status === 401);
check("dev login unknown platform stored as null",
  (await devLogin("kabir@splitkaro.test", { platform: "windows" })).status === 200 && rowCount(`platform = 'windows'`) === 0);
check("google garbage token -> 401", (await call("/api/mobile/auth/google", { body: { idToken: "a.b.c" } })).status === 401);

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;

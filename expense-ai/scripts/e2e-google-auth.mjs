// End-to-end check of POST /api/mobile/auth/google with test-signed ID tokens. Writes
// data, so it must only ever run against a throwaway local Postgres, never the live DB.
// The server must run with scripts/mock-google-jwks.mjs preloaded and the same
// MOCK_GOOGLE_JWKS_FILE, so "Google's" keys are the ones this script holds.
// Recipe: docs/native-app/PHASES.md -> "Local test database".
// Usage (from expense-ai/): node scripts/e2e-google-auth.mjs
// (server on http://localhost:3100; set E2E_BASE_URL for an --experimental-https one)
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(process.cwd() + "/package.json");
require("dotenv").config({ quiet: true });
const { encode } = require("next-auth/jwt");

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const PG_PORT = process.env.E2E_PG_PORT ?? "55432";
const JWKS_FILE = process.env.MOCK_GOOGLE_JWKS_FILE;
const WEB_CLIENT_ID = process.env.GOOGLE_CLIENT_ID?.trim();
const MOBILE_CLIENT_ID = (process.env.GOOGLE_MOBILE_CLIENT_IDS ?? "").split(",")[0]?.trim();
const UNAVAILABLE = "Google sign-in is temporarily unavailable";
const INVALID = "Invalid Google sign-in token";
const UNVERIFIED = "Google account email is not verified";

if (!JWKS_FILE) {
  console.error("ABORT: set MOCK_GOOGLE_JWKS_FILE to the same file the server's mock-google-jwks.mjs preload reads.");
  process.exit(1);
}
if (!WEB_CLIENT_ID) {
  console.error("ABORT: GOOGLE_CLIENT_ID is not set (in .env or the shell); it must match the server's.");
  process.exit(1);
}

let pass = 0, fail = 0;
const check = (name, ok, extra = "") => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  -- " + extra : ""}`);
};
const skip = (name, why) => console.log(`SKIP  ${name}  -- ${why}`);
// Prisma stores timestamp(3) in UTC; the local cluster's session TZ is IST. No shell,
// so cmd.exe can't reinterpret the quotes, pipes and > in the SQL.
const sql = (q) =>
  execFileSync("psql", ["-h", "localhost", "-p", PG_PORT, "-U", "postgres", "-d", "splitkaro_test", "-tAc",
    q.replaceAll("now()", "(now() at time zone 'utc')")]).toString().trim();

// Every call gets its own rate-limit bucket (30/min per x-forwarded-for), except the 429 check.
async function call(path, { method = "POST", body, rawBody, bearer, ip = `e2e-${randomUUID()}` } = {}) {
  const headers = { "Content-Type": "application/json", "X-Forwarded-For": ip };
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const google = (idToken, extra = {}, opts = {}) =>
  call("/api/mobile/auth/google", { body: { idToken, ...extra }, ...opts });

// Fresh kids per run: the server's jose cache keeps the last run's keys for 10 minutes.
// Two keys, like Google's set, so a token without a kid can't pick the only key.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = `e2e-${randomUUID()}`;
const OTHER_KID = `e2e-${randomUUID()}`;
const jwk = (key, kid) => ({ ...key.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" });
const serveKeys = () =>
  writeFileSync(JWKS_FILE, JSON.stringify({ keys: [jwk(publicKey, KID), jwk(other.publicKey, OTHER_KID)] }));
const serveRaw = (text) => writeFileSync(JWKS_FILE, text);

// Emails carry this run's tag so cleanup can find them without LIKE wildcards.
const RUN = randomUUID().replaceAll("-", "");
const email = (label) => `e2e-g-${label}-${RUN}@splitkaro.test`;

const b64u = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
// JSON.stringify drops undefined, so passing a claim as undefined removes it.
function idToken(claims = {}, header = {}, key = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64u({ alg: "RS256", typ: "JWT", kid: KID, ...header })}.${b64u({
    iss: "https://accounts.google.com",
    aud: WEB_CLIENT_ID,
    azp: "e2e-android.apps.googleusercontent.com",
    sub: randomUUID(),
    email: email("default"),
    email_verified: true,
    name: "E2E Google",
    iat: now,
    exp: now + 300,
    ...claims,
  })}`;
  return `${input}.${sign("sha256", Buffer.from(input), key).toString("base64url")}`;
}

for (let i = 0; i < 90; i++) {
  try { await fetch(BASE + "/api/me"); break; } catch { await new Promise((r) => setTimeout(r, 2000)); }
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
  token: { sub: markerId, id: markerId, email: markerEmail, name: "marker", provider: "google" },
});
const probe = await call("/api/me", { method: "GET", bearer: markerBearer });
sql(`delete from "User" where id = '${markerId}'`);
if (probe.status !== 200 || probe.json?.id !== markerId) {
  console.error(`ABORT: the server at ${BASE} is not using the local test DB on port ${PG_PORT} (probe ${probe.status}).`);
  process.exit(1);
}

const cleanup = () => {
  sql(`delete from "MobileSession" where "userId" in (select id from "User" where position('${RUN}' in email) > 0)`);
  sql(`delete from "User" where position('${RUN}' in email) > 0`);
};

try {
  // 1. Key-fetch failures, before this run's first successful fetch. A failed fetch
  //    doesn't move jose's timestamp, so each of these requests fetches again.
  serveRaw(JSON.stringify({ outage: true }));
  let outage = await google(idToken());
  if (outage.status === 401) {
    // The previous run's keys are inside jose's 30 s cooldown, so it won't refetch yet.
    console.log("      (waiting 31 s for the server's JWKS cooldown from a previous run)");
    await new Promise((r) => setTimeout(r, 31_000));
    outage = await google(idToken());
  }
  check("JWKS outage -> 503", outage.status === 503 && outage.json?.message === UNAVAILABLE, `got ${outage.status}`);
  for (const [label, text] of [
    ["timeout", JSON.stringify({ timeout: true })],
    ["HTTP 500", JSON.stringify({ status: 500 })],
    ["non-JSON body", "<html>gateway error</html>"],
    ["malformed key set", JSON.stringify({ keys: "x" })],
  ]) {
    serveRaw(text);
    const r = await google(idToken());
    check(`JWKS ${label} -> 503`, r.status === 503 && r.json?.message === UNAVAILABLE, `got ${r.status}`);
  }

  // 2. A valid token. Anything but 200 means the server isn't reading our key file.
  serveKeys();
  const newEmail = email("new");
  const first = await google(idToken({ email: newEmail.toUpperCase(), name: "New Person" }), {
    platform: "android",
    deviceName: "  Pixel 9  ",
  });
  if (first.status !== 200) {
    console.error(
      `ABORT: a token signed with this run's key got ${first.status} (${first.json?.message}). Start next dev with ` +
        `NODE_OPTIONS="--import file:///<abs path, spaces as %20>/scripts/mock-google-jwks.mjs" and the same MOCK_GOOGLE_JWKS_FILE.`,
    );
    process.exitCode = 1;
  } else {
    const t = first.json;
    check(
      "valid token -> 200 with the token shape",
      typeof t.accessToken === "string" &&
        /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(t.refreshToken) &&
        Number.isFinite(Date.parse(t.accessTokenExpiresAt)) &&
        Number.isFinite(Date.parse(t.refreshTokenExpiresAt)),
    );
    check("new user: email normalized to lowercase", t.user.email === newEmail, t.user.email);
    check("new user: name from the token", t.user.name === "New Person", t.user.name);
    const row = sql(
      `select provider || '|' || coalesce(platform, '') || '|' || coalesce("deviceName", '') from "MobileSession" where "userId" = '${t.user.id}'`,
    );
    check("session row: provider google, platform and trimmed device name", row === "google|android|Pixel 9", row);

    const me = await call("/api/me", { method: "GET", bearer: t.accessToken });
    check("access token works on /api/me", me.status === 200 && me.json?.id === t.user.id, `got ${me.status}`);
    const refreshed = await call("/api/mobile/auth/refresh", { body: { refreshToken: t.refreshToken } });
    check(
      "google session refreshes and rotates",
      refreshed.status === 200 && refreshed.json?.refreshToken !== t.refreshToken && refreshed.json?.user?.id === t.user.id,
      `got ${refreshed.status}`,
    );

    // 3. Account linking: the same email used on the web lands on the same user id.
    const webId = randomUUID();
    const webEmail = email("web");
    sql(`insert into "User" (id, email, name, "updatedAt") values ('${webId}', '${webEmail}', 'Chosen Name', now())`);
    const linked = await google(idToken({ email: webEmail.replace("e2e-g-web", "E2E-G-Web"), name: "Google Name" }));
    check("existing web user (email in another case) -> same user id", linked.json?.user?.id === webId, `got ${linked.status}`);
    // Current behaviour for web and mobile alike (API_CONTRACT Q16), unlike dev login.
    check("existing user: name overwritten by the Google name", sql(`select name from "User" where id = '${webId}'`) === "Google Name");

    const legacyId = randomUUID();
    const legacyEmail = email("legacy").replace("e2e-g-legacy", "E2E-G-Legacy");
    sql(`insert into "User" (id, email, name, "updatedAt") values ('${legacyId}', '${legacyEmail}', 'Legacy', now())`);
    const legacy = await google(idToken({ email: legacyEmail.toLowerCase() }));
    check(
      "legacy mixed-case row -> same user id, email stored lowercase",
      legacy.json?.user?.id === legacyId && sql(`select email from "User" where id = '${legacyId}'`) === legacyEmail.toLowerCase(),
      `got ${legacy.status}`,
    );

    // An address with both a legacy mixed-case row and a lowercase row: the lowercase one
    // must win, or normalizing the other row's email would hit the unique index (500).
    const dupMixedId = randomUUID();
    const dupLowerId = randomUUID();
    const dupEmail = email("dup");
    sql(`insert into "User" (id, email, name, "updatedAt") values ('${dupMixedId}', '${dupEmail.replace("e2e-g-dup", "E2E-G-Dup")}', 'Mixed', now())`);
    sql(`insert into "User" (id, email, name, "updatedAt") values ('${dupLowerId}', '${dupEmail}', 'Lower', now())`);
    const dup = await google(idToken({ email: dupEmail }));
    check(
      "case-variant duplicate rows -> the lowercase row, other row untouched",
      dup.status === 200 && dup.json?.user?.id === dupLowerId && sql(`select name from "User" where id = '${dupMixedId}'`) === "Mixed",
      `got ${dup.status}`,
    );

    // 4. Wildcards in an address must never match someone else (6ea9735).
    const victimId = randomUUID();
    const existingIds = new Set([victimId]);
    sql(`insert into "User" (id, email, name, "updatedAt") values ('${victimId}', '${email("aarav")}', 'Victim', now())`);
    for (const attacker of [email("a_rav"), email("a%")]) {
      const r = await google(idToken({ email: attacker, name: "Attacker" }));
      // Each attacker address also matches the earlier attacker rows if escaping regresses.
      check(
        `"${attacker.split("-")[2]}" signs in as a new user, not an existing one`,
        r.status === 200 && !existingIds.has(r.json?.user?.id) && r.json?.user?.email === attacker,
        `got ${r.status}`,
      );
      existingIds.add(r.json?.user?.id);
    }
    check(
      "victim and earlier attacker rows untouched",
      sql(`select name from "User" where id = '${victimId}'`) === "Victim" &&
        sql(`select count(*) from "User" where email = '${email("a_rav")}'`) === "1",
    );

    // 5. Parallel first sign-ins for one email (double tap, retry) share one row.
    const raceEmail = email("race");
    const race = await Promise.all([0, 1, 2].map(() => google(idToken({ email: raceEmail }))));
    const raceIds = new Set(race.map((r) => r.json?.user?.id));
    check(
      "3 parallel first sign-ins -> all 200, one user",
      race.every((r) => r.status === 200) && raceIds.size === 1 && sql(`select count(*) from "User" where email = '${raceEmail}'`) === "1",
      race.map((r) => r.status).join(","),
    );

    // 6. Claims.
    const noName = await google(idToken({ email: email("noname"), name: undefined }));
    check("missing name -> email local part", noName.json?.user?.name === email("noname").split("@")[0], `got ${noName.status}`);
    const shortIss = await google(idToken({ iss: "accounts.google.com" }));
    check("issuer without scheme -> 200", shortIss.status === 200, `got ${shortIss.status}`);
    const rotated = await google(idToken({}, { kid: OTHER_KID }, other.privateKey));
    check("token signed by the set's other key (rotation) -> 200", rotated.status === 200, `got ${rotated.status}`);
    const audArray = await google(idToken({ aud: ["someone-else.apps.googleusercontent.com", WEB_CLIENT_ID] }));
    check("aud array containing the web client -> 200", audArray.status === 200, `got ${audArray.status}`);
    if (MOBILE_CLIENT_ID) {
      const mobileAud = await google(idToken({ aud: MOBILE_CLIENT_ID }));
      check("aud = a GOOGLE_MOBILE_CLIENT_IDS entry -> 200", mobileAud.status === 200, `got ${mobileAud.status}`);
    } else {
      skip("aud = a GOOGLE_MOBILE_CLIENT_IDS entry -> 200", "GOOGLE_MOBILE_CLIENT_IDS is empty in this shell");
    }

    const now = Math.floor(Date.now() / 1000);
    const hmac = (header, payload) => {
      const input = `${b64u(header)}.${b64u(payload)}`;
      return `${input}.${createHmac("sha256", "secret").update(input).digest("base64url")}`;
    };
    // Every rejected token carries its own address, so the final check sees any row one created.
    const rej = (label) => email(`rej${label}`);
    const valid = idToken({ email: rej("base") });
    const [h, p, s] = valid.split(".");
    const tampered = JSON.parse(Buffer.from(p, "base64url").toString());
    tampered.email = rej("tampered");
    const rejected = [
      ["wrong audience", idToken({ email: rej("aud"), aud: "407408718192.apps.googleusercontent.com" }), INVALID],
      ["wrong issuer", idToken({ email: rej("iss"), iss: "https://accounts.example.com" }), INVALID],
      ["expired", idToken({ email: rej("exp"), iat: now - 3900, exp: now - 300 }), INVALID],
      ["not yet valid (nbf)", idToken({ email: rej("nbf"), nbf: now + 600 }), INVALID],
      ["email_verified false", idToken({ email: rej("vfalse"), email_verified: false }), UNVERIFIED],
      ['email_verified "true" (string)', idToken({ email: rej("vstring"), email_verified: "true" }), UNVERIFIED],
      ["email_verified missing", idToken({ email: rej("vmissing"), email_verified: undefined }), UNVERIFIED],
      ["email missing", idToken({ email: undefined }), UNVERIFIED],
      ["signed by another key, same kid", idToken({ email: rej("key") }, {}, other.privateKey), INVALID],
      ["unknown kid", idToken({ email: rej("kid") }, { kid: `unknown-${RUN}` }), INVALID],
      ["no kid", idToken({ email: rej("nokid") }, { kid: undefined }), INVALID],
      ["alg HS256", hmac({ alg: "HS256", typ: "JWT", kid: KID }, JSON.parse(Buffer.from(p, "base64url").toString())), INVALID],
      ["alg none", `${b64u({ alg: "none", typ: "JWT", kid: KID })}.${p}.`, INVALID],
      ["tampered payload", `${h}.${b64u(tampered)}.${s}`, INVALID],
      ["garbage", "a.b.c", INVALID],
    ];
    for (const [label, token, message] of rejected) {
      const r = await google(token);
      check(`${label} -> 401 "${message}"`, r.status === 401 && r.json?.message === message, `got ${r.status} ${r.json?.message ?? ""}`);
    }
    check(
      "rejected tokens created no users",
      sql(`select count(*) from "User" where position('e2e-g-rej' in email) > 0 and position('${RUN}' in email) > 0`) === "0",
    );

    // 7. Request validation happens before any token work.
    for (const [label, opts] of [
      ["non-JSON body", { rawBody: "{not json" }],
      ["JSON null", { rawBody: "null" }],
      ["no idToken", { body: {} }],
      ["idToken not a string", { body: { idToken: 123 } }],
      ["idToken whitespace", { body: { idToken: "   " } }],
    ]) {
      const r = await call("/api/mobile/auth/google", opts);
      check(`${label} -> 400`, r.status === 400 && typeof r.json?.message === "string", `got ${r.status}`);
    }

    // 8. Device info is optional and bounded.
    const device = await google(idToken({ email: email("device") }), { platform: "windows", deviceName: "x".repeat(150) });
    const deviceRow = sql(
      `select coalesce(platform, 'null') || '|' || length("deviceName") from "MobileSession" where "userId" = '${device.json?.user?.id}'`,
    );
    check("unknown platform stored as null, device name capped at 100", deviceRow === "null|100", deviceRow);

    // 9. Rate limit: 30 per minute per client IP, checked before the body is read.
    const bucket = `e2e-${randomUUID()}`;
    const burst = [];
    for (let i = 0; i < 31; i++) burst.push((await call("/api/mobile/auth/google", { body: {}, ip: bucket })).status);
    check("31st request in a minute -> 429", burst.slice(0, 30).every((s) => s === 400) && burst[30] === 429, burst.slice(-3).join(","));
  }
} finally {
  // Leave the key file serving keys, so a later manual request isn't stuck in "outage".
  serveKeys();
  cleanup();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = process.exitCode || (fail ? 1 : 0);

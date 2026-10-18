// End-to-end check of POST /api/mobile/auth/google and its nonce endpoint with test-signed
// ID tokens. Writes data, so it must only ever run against a throwaway local Postgres,
// never the live DB. The server must run with scripts/mock-google-jwks.mjs preloaded and
// the same MOCK_GOOGLE_JWKS_FILE, so "Google's" keys are the ones this script holds.
// Recipe: docs/native-app/PHASES.md -> "Local test database".
// Usage (from expense-ai/): node scripts/e2e-google-auth.mjs
// (server on http://localhost:3100; set E2E_BASE_URL for an --experimental-https one)
// 72 checks; 73 with GOOGLE_MOBILE_CLIENT_IDS set. The two used-nonce marker checks read
// Redis, so they run only with a loopback REDIS_URL and are skipped otherwise. Expired
// nonces are minted here with the server's construction, so NEXTAUTH_SECRET must match it.
// Redis-down mode: stop dev-redis, run with E2E_REDIS_DOWN=1 (2 checks, no DB writes
// through the server), then restart dev-redis.
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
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
const EXPIRED = "Sign-in expired, please try again";
const NONCE_PATTERN = /^[A-Za-z0-9_-]{48}$/;
const NONCE_TTL_SECONDS = 600;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

if (!JWKS_FILE) {
  console.error("ABORT: set MOCK_GOOGLE_JWKS_FILE to the same file the server's mock-google-jwks.mjs preload reads.");
  process.exit(1);
}
if (!WEB_CLIENT_ID) {
  console.error("ABORT: GOOGLE_CLIENT_ID is not set (in .env or the shell); it must match the server's.");
  process.exit(1);
}
if (!process.env.NEXTAUTH_SECRET) {
  console.error("ABORT: NEXTAUTH_SECRET is not set (in .env or the shell); it must match the server's.");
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

// Every call gets its own rate-limit bucket (30/min per x-forwarded-for), except the 429 checks.
async function call(path, { method = "POST", body, rawBody, bearer, ip = `e2e-${randomUUID()}` } = {}) {
  const headers = { "Content-Type": "application/json", "X-Forwarded-For": ip };
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, headers: res.headers };
}
const google = (idToken, extra = {}, opts = {}) =>
  call("/api/mobile/auth/google", { body: { idToken, ...extra }, ...opts });
const nonceCall = (opts = {}) => call("/api/mobile/auth/google/nonce", opts);

async function freshNonce() {
  const r = await nonceCall();
  if (r.status !== 200 || typeof r.json?.nonce !== "string") throw new Error(`nonce endpoint answered ${r.status}`);
  return r.json.nonce;
}
// Well-formed, but never issued by the server: its tag can't match.
const unissuedNonce = () => randomBytes(36).toString("base64url");
// The server's construction: random(16) || expiry(u32 BE) || HMAC(k, random || expiry)[0:16].
const NONCE_KEY = createHmac("sha256", process.env.NEXTAUTH_SECRET).update("mobile-google-nonce-v1").digest();
const nonceTag = (body, key) => createHmac("sha256", key).update(body).digest().subarray(0, 16);
function mintNonce(expSeconds, key = NONCE_KEY) {
  const body = Buffer.alloc(20);
  randomBytes(16).copy(body);
  body.writeUInt32BE(expSeconds, 16);
  return Buffer.concat([body, nonceTag(body, key)]).toString("base64url");
}
const nonceExp = (nonce) => Buffer.from(nonce, "base64url").readUInt32BE(16);
const tamperTag = (nonce) => nonce.slice(0, -1) + (nonce.endsWith("A") ? "B" : "A");
function tamperExpiry(nonce) {
  const raw = Buffer.from(nonce, "base64url");
  raw.writeUInt32BE(raw.readUInt32BE(16) + 3600, 16);
  return raw.toString("base64url");
}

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
// JSON.stringify drops undefined, so passing a claim as undefined removes it. Without a
// nonce claim given, each token carries a fresh nonce from the server.
async function idToken(claims = {}, header = {}, key = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const nonce = Object.hasOwn(claims, "nonce") ? claims.nonce : await freshNonce();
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
    nonce,
  })}`;
  return `${input}.${sign("sha256", Buffer.from(input), key).toString("base64url")}`;
}
const userCount = (address) => sql(`select count(*) from "User" where email = '${address}'`);

for (let i = 0; i < 90; i++) {
  try { await fetch(BASE + "/api/me"); break; } catch { await new Promise((r) => setTimeout(r, 2000)); }
}

if (process.env.E2E_REDIS_DOWN === "1") {
  // Only reads: the used-nonce check fails before any user or session write.
  serveKeys();
  const timed = async (request) => {
    const started = Date.now();
    const r = await request();
    return { ...r, ms: Date.now() - started };
  };
  const nonce = await timed(() => nonceCall());
  check(
    "Redis down: nonce endpoint still -> 200 (issuing is stateless) within 4 s",
    nonce.status === 200 && NONCE_PATTERN.test(nonce.json?.nonce) && nonce.ms < 4000,
    `got ${nonce.status} in ${nonce.ms} ms`,
  );
  const token = await idToken({ email: email("redisdown"), nonce: nonce.json?.nonce });
  let signIn = await timed(() => google(token));
  if (signIn.status === 401 && signIn.json?.message === INVALID) {
    // The previous run's keys are inside jose's 30 s cooldown, so it won't fetch ours yet.
    console.log("      (waiting 31 s for the server's JWKS cooldown from a previous run)");
    await new Promise((r) => setTimeout(r, 31_000));
    signIn = await timed(() => google(token));
  }
  check(
    "Redis down: signed token -> 503 (not 401) within 4 s",
    signIn.status === 503 && signIn.json?.message === UNAVAILABLE && signIn.ms < 4000,
    `got ${signIn.status} in ${signIn.ms} ms`,
  );
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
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
  //    doesn't move jose's timestamp, so each of these requests fetches again. The tokens
  //    carry no nonce: the signature step fails first, so these never depend on Redis.
  serveRaw(JSON.stringify({ outage: true }));
  let outage = await google(await idToken({ nonce: undefined }));
  if (outage.status === 401) {
    // The previous run's keys are inside jose's 30 s cooldown, so it won't refetch yet.
    console.log("      (waiting 31 s for the server's JWKS cooldown from a previous run)");
    await new Promise((r) => setTimeout(r, 31_000));
    outage = await google(await idToken({ nonce: undefined }));
  }
  check("JWKS outage -> 503", outage.status === 503 && outage.json?.message === UNAVAILABLE, `got ${outage.status}`);
  for (const [label, text] of [
    ["timeout", JSON.stringify({ timeout: true })],
    ["HTTP 500", JSON.stringify({ status: 500 })],
    ["non-JSON body", "<html>gateway error</html>"],
    ["malformed key set", JSON.stringify({ keys: "x" })],
  ]) {
    serveRaw(text);
    const r = await google(await idToken({ nonce: undefined }));
    check(`JWKS ${label} -> 503`, r.status === 503 && r.json?.message === UNAVAILABLE, `got ${r.status}`);
  }

  // 2. A valid token. Anything but 200 means the server isn't reading our key file.
  serveKeys();
  const newEmail = email("new");
  const first = await google(await idToken({ email: newEmail.toUpperCase(), name: "New Person" }), {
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
    const linked = await google(await idToken({ email: webEmail.replace("e2e-g-web", "E2E-G-Web"), name: "Google Name" }));
    check("existing web user (email in another case) -> same user id", linked.json?.user?.id === webId, `got ${linked.status}`);
    // A name the user chose is kept; Google's name only fills a new or blank one (Q16).
    check(
      "Google sign-in keeps an existing user's custom name",
      sql(`select name from "User" where id = '${webId}'`) === "Chosen Name" && linked.json?.user?.name === "Chosen Name",
      `${sql(`select name from "User" where id = '${webId}'`)} / ${linked.json?.user?.name}`,
    );
    for (const [label, stored] of [["null", "null"], ["blank", "'   '"]]) {
      const blankId = randomUUID();
      const blankEmail = email(`blank${label}`);
      sql(`insert into "User" (id, email, name, "updatedAt") values ('${blankId}', '${blankEmail}', ${stored}, now())`);
      const r = await google(await idToken({ email: blankEmail, name: "Google Fill" }));
      check(
        `existing user with a ${label} name -> filled with the Google name`,
        r.json?.user?.id === blankId && sql(`select name from "User" where id = '${blankId}'`) === "Google Fill",
        `got ${r.status}`,
      );
    }

    const legacyId = randomUUID();
    const legacyEmail = email("legacy").replace("e2e-g-legacy", "E2E-G-Legacy");
    sql(`insert into "User" (id, email, name, "updatedAt") values ('${legacyId}', '${legacyEmail}', 'Legacy', now())`);
    const legacy = await google(await idToken({ email: legacyEmail.toLowerCase() }));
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
    const dup = await google(await idToken({ email: dupEmail }));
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
      const r = await google(await idToken({ email: attacker, name: "Attacker" }));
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
      sql(`select name from "User" where id = '${victimId}'`) === "Victim" && userCount(email("a_rav")) === "1",
    );

    // 5. Parallel first sign-ins for one email (double tap, retry) share one row. Each
    //    token has its own nonce, like three separate taps.
    const raceEmail = email("race");
    const raceTokens = await Promise.all([0, 1, 2].map(() => idToken({ email: raceEmail })));
    const race = await Promise.all(raceTokens.map((token) => google(token)));
    const raceIds = new Set(race.map((r) => r.json?.user?.id));
    check(
      "3 parallel first sign-ins -> all 200, one user",
      race.every((r) => r.status === 200) && raceIds.size === 1 && userCount(raceEmail) === "1",
      race.map((r) => r.status).join(","),
    );

    // 6. Claims.
    const noName = await google(await idToken({ email: email("noname"), name: undefined }));
    check("missing name -> email local part", noName.json?.user?.name === email("noname").split("@")[0], `got ${noName.status}`);
    const shortIss = await google(await idToken({ iss: "accounts.google.com" }));
    check("issuer without scheme -> 200", shortIss.status === 200, `got ${shortIss.status}`);
    const rotated = await google(await idToken({}, { kid: OTHER_KID }, other.privateKey));
    check("token signed by the set's other key (rotation) -> 200", rotated.status === 200, `got ${rotated.status}`);
    const audArray = await google(await idToken({ aud: ["someone-else.apps.googleusercontent.com", WEB_CLIENT_ID] }));
    check("aud array containing the web client -> 200", audArray.status === 200, `got ${audArray.status}`);
    if (MOBILE_CLIENT_ID) {
      const mobileAud = await google(await idToken({ aud: MOBILE_CLIENT_ID }));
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
    const valid = await idToken({ email: rej("base") });
    const [h, p, s] = valid.split(".");
    const tampered = JSON.parse(Buffer.from(p, "base64url").toString());
    tampered.email = rej("tampered");
    const rejected = [
      ["wrong audience", await idToken({ email: rej("aud"), aud: "407408718192.apps.googleusercontent.com" }), INVALID],
      ["wrong issuer", await idToken({ email: rej("iss"), iss: "https://accounts.example.com" }), INVALID],
      ["expired", await idToken({ email: rej("exp"), iat: now - 3900, exp: now - 300 }), INVALID],
      ["not yet valid (nbf)", await idToken({ email: rej("nbf"), nbf: now + 600 }), INVALID],
      ["email_verified false", await idToken({ email: rej("vfalse"), email_verified: false }), UNVERIFIED],
      ['email_verified "true" (string)', await idToken({ email: rej("vstring"), email_verified: "true" }), UNVERIFIED],
      ["email_verified missing", await idToken({ email: rej("vmissing"), email_verified: undefined }), UNVERIFIED],
      ["email missing", await idToken({ email: undefined }), UNVERIFIED],
      ["signed by another key, same kid", await idToken({ email: rej("key") }, {}, other.privateKey), INVALID],
      ["unknown kid", await idToken({ email: rej("kid") }, { kid: `unknown-${RUN}` }), INVALID],
      ["no kid", await idToken({ email: rej("nokid") }, { kid: undefined }), INVALID],
      ["alg HS256", hmac({ alg: "HS256", typ: "JWT", kid: KID }, JSON.parse(Buffer.from(p, "base64url").toString())), INVALID],
      ["alg none", `${b64u({ alg: "none", typ: "JWT", kid: KID })}.${p}.`, INVALID],
      ["tampered payload", `${h}.${b64u(tampered)}.${s}`, INVALID],
      ["garbage", "a.b.c", INVALID],
      // Nonce claims: a missing, malformed, forged or expired one is rejected before Redis is touched.
      ["missing nonce claim", await idToken({ email: rej("nononce"), nonce: undefined }), INVALID],
      ["nonce claim a number", await idToken({ email: rej("noncenum"), nonce: 123 }), INVALID],
      ["nonce claim empty", await idToken({ email: rej("nonceempty"), nonce: "" }), INVALID],
      ["nonce claim 2000 chars", await idToken({ email: rej("noncelong"), nonce: "x".repeat(2000) }), INVALID],
      ['nonce claim "*"', await idToken({ email: rej("noncestar"), nonce: "*" }), INVALID],
      ['nonce claim 48 chars with "+"', await idToken({ email: rej("nonceplus"), nonce: `+${unissuedNonce().slice(1)}` }), INVALID],
      ["nonce in the old 43-char format", await idToken({ email: rej("nonceold"), nonce: randomBytes(32).toString("base64url") }), INVALID],
      ["nonce never issued", await idToken({ email: rej("nonceunissued"), nonce: unissuedNonce() }), INVALID],
      ["nonce with a tampered tag", await idToken({ email: rej("noncetag"), nonce: tamperTag(await freshNonce()) }), INVALID],
      ["nonce with a tampered expiry", await idToken({ email: rej("nonceexp"), nonce: tamperExpiry(await freshNonce()) }), INVALID],
      ["nonce tagged with another key", await idToken({ email: rej("noncekey"), nonce: mintNonce(now + 300, randomBytes(32)) }), INVALID],
      ["nonce expired 1 s ago", await idToken({ email: rej("noncelate"), nonce: mintNonce(now - 1) }), EXPIRED],
      ["nonce expiring this second", await idToken({ email: rej("noncenow"), nonce: mintNonce(now) }), EXPIRED],
    ];
    for (const [label, token, message] of rejected) {
      const r = await google(token);
      check(`${label} -> 401 "${message}"`, r.status === 401 && r.json?.message === message, `got ${r.status} ${r.json?.message ?? ""}`);
    }

    // 7. Nonce issuing.
    const [n1, n2] = await Promise.all([nonceCall(), nonceCall()]);
    const ahead = (Date.parse(n1.json?.expiresAt) - Date.now()) / 1000;
    check(
      "nonce endpoint -> 200 { nonce, expiresAt }, no-store, unique",
      n1.status === 200 &&
        NONCE_PATTERN.test(n1.json?.nonce) &&
        NONCE_PATTERN.test(n2.json?.nonce) &&
        n1.json.nonce !== n2.json.nonce &&
        ahead > NONCE_TTL_SECONDS - 30 &&
        ahead <= NONCE_TTL_SECONDS + 5 &&
        nonceExp(n1.json.nonce) * 1000 === Date.parse(n1.json.expiresAt) &&
        (n1.headers.get("cache-control") ?? "").includes("no-store"),
      `got ${n1.status}, expires in ${Math.round(ahead)} s, cache-control ${n1.headers.get("cache-control")}`,
    );
    const nonceGet = await nonceCall({ method: "GET" });
    check("nonce endpoint GET -> 405", nonceGet.status === 405, `got ${nonceGet.status}`);

    // 8. Nonce use: single use, consumed only by a fully valid token.
    const onceEmail = email("once");
    const onceToken = await idToken({ email: onceEmail });
    const onceFirst = await google(onceToken);
    const onceAgain = await google(onceToken);
    check(
      "same token twice -> 200 then 401 expired",
      onceFirst.status === 200 && onceAgain.status === 401 && onceAgain.json?.message === EXPIRED,
      `got ${onceFirst.status}, ${onceAgain.status} ${onceAgain.json?.message ?? ""}`,
    );
    const consumed = JSON.parse(Buffer.from(onceToken.split(".")[1], "base64url").toString()).nonce;
    const reuse = await google(await idToken({ email: rej("reuse"), nonce: consumed }));
    check(
      "second token reusing a consumed nonce -> 401 expired, no user",
      reuse.status === 401 && reuse.json?.message === EXPIRED && userCount(rej("reuse")) === "0",
      `got ${reuse.status} ${reuse.json?.message ?? ""}`,
    );

    const parallelEmail = email("parallel");
    const parallelToken = await idToken({ email: parallelEmail });
    const parallel = await Promise.all([0, 1, 2].map(() => google(parallelToken)));
    const sessions = sql(
      `select count(*) from "MobileSession" where "userId" in (select id from "User" where email = '${parallelEmail}')`,
    );
    check(
      "same token x3 in parallel -> one 200, two 401 expired, one session",
      parallel.filter((r) => r.status === 200).length === 1 &&
        parallel.filter((r) => r.status === 401 && r.json?.message === EXPIRED).length === 2 &&
        sessions === "1",
      `${parallel.map((r) => r.status).join(",")}, sessions ${sessions}`,
    );

    const forgedNonce = await freshNonce();
    const forgedValid = await idToken({ email: email("forged"), nonce: forgedNonce });
    const [fh, fp] = forgedValid.split(".");
    const forged = await google(`${fh}.${fp}.${forgedValid.split(".")[2].split("").reverse().join("")}`);
    const afterForged = await google(forgedValid);
    check(
      "bad signature carrying nonce N -> 401 invalid, then a genuine token with N -> 200",
      forged.status === 401 && forged.json?.message === INVALID && afterForged.status === 200,
      `got ${forged.status}, ${afterForged.status}`,
    );

    const unverifiedNonce = await freshNonce();
    const unverified = await google(
      await idToken({ email: rej("unverifiednonce"), email_verified: false, nonce: unverifiedNonce }),
    );
    const afterUnverified = await google(await idToken({ email: email("verifiednonce"), nonce: unverifiedNonce }));
    check(
      "unverified email with nonce N -> 401 unverified, then a verified token with N -> 200",
      unverified.status === 401 && unverified.json?.message === UNVERIFIED && afterUnverified.status === 200,
      `got ${unverified.status}, ${afterUnverified.status}`,
    );

    let redisHost = "";
    try { redisHost = new URL(process.env.REDIS_URL ?? "").hostname; } catch {}
    if (LOOPBACK_HOSTS.has(redisHost)) {
      const { createClient } = require("redis");
      const redis = createClient({ url: process.env.REDIS_URL });
      await redis.connect();
      try {
        const issued = await freshNonce();
        const stored = (await redis.exists(`google-nonce:${issued}`)) + (await redis.exists(`google-nonce-used:${issued}`));
        check("issuing a nonce writes nothing to Redis", stored === 0, `${stored} keys`);
        // The marker must live until the nonce's own expiry (+1 s), not some other TTL.
        const ttl = await redis.ttl(`google-nonce-used:${consumed}`);
        const expected = nonceExp(consumed) - Math.floor(Date.now() / 1000) + 1;
        check(
          "used-nonce marker expires with the nonce (TTL = exp - now + 1)",
          ttl >= expected - 3 && ttl <= expected + 1 && expected > NONCE_TTL_SECONDS - 120,
          `ttl ${ttl}, expected ${expected}`,
        );
      } finally {
        await redis.quit();
      }
    } else {
      for (const name of ["issuing a nonce writes nothing to Redis", "used-nonce marker expires with the nonce (TTL = exp - now + 1)"]) {
        skip(name, `REDIS_URL host "${redisHost}" is not loopback`);
      }
    }

    check(
      "rejected tokens created no users",
      sql(`select count(*) from "User" where position('e2e-g-rej' in email) > 0 and position('${RUN}' in email) > 0`) === "0",
    );

    // 9. Request validation happens before any token work.
    for (const [label, opts] of [
      ["non-JSON body", { rawBody: "{not json" }],
      ["JSON null", { rawBody: "null" }],
      ["JSON array", { rawBody: "[]" }],
      ["no idToken", { body: {} }],
      ["idToken not a string", { body: { idToken: 123 } }],
      ["idToken whitespace", { body: { idToken: "   " } }],
    ]) {
      const r = await call("/api/mobile/auth/google", opts);
      check(`${label} -> 400`, r.status === 400 && typeof r.json?.message === "string", `got ${r.status}`);
    }

    // 10. Device info is optional and bounded.
    const device = await google(await idToken({ email: email("device") }), { platform: "windows", deviceName: "x".repeat(150) });
    const deviceRow = sql(
      `select coalesce(platform, 'null') || '|' || length("deviceName") from "MobileSession" where "userId" = '${device.json?.user?.id}'`,
    );
    check("unknown platform stored as null, device name capped at 100", deviceRow === "null|100", deviceRow);

    // 11. Rate limits: 30 per minute per client IP, each route its own bucket.
    const bucket = `e2e-${randomUUID()}`;
    const burst = [];
    for (let i = 0; i < 31; i++) burst.push((await call("/api/mobile/auth/google", { body: {}, ip: bucket })).status);
    check("31st request in a minute -> 429", burst.slice(0, 30).every((s) => s === 400) && burst[30] === 429, burst.slice(-3).join(","));
    const nonceBurst = [];
    for (let i = 0; i < 31; i++) nonceBurst.push((await nonceCall({ ip: bucket })).status);
    check(
      "nonce endpoint: 31st request in a minute -> 429, separate from the sign-in bucket",
      nonceBurst.slice(0, 30).every((s) => s === 200) && nonceBurst[30] === 429,
      nonceBurst.slice(-3).join(","),
    );
  }
} finally {
  // Leave the key file serving keys, so a later manual request isn't stuck in "outage".
  serveKeys();
  cleanup();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = process.exitCode || (fail ? 1 : 0);

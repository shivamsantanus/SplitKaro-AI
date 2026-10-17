// Dev-only preload for `next dev`: answers jose's fetch of Google's JWKS from a local
// file, so the real /api/mobile/auth/google route can be tested end to end
// (scripts/e2e-google-auth.mjs). Recipe: docs/native-app/PHASES.md -> "Local test database".
// Start the server with NODE_OPTIONS="--import file:///D:/SplitKaro%20AI/expense-ai/scripts/mock-google-jwks.mjs"
// and MOCK_GOOGLE_JWKS_FILE=<a scratch file>. The file's contents pick the answer:
//   {"keys":[...]}    200 with that key set
//   {"outage":true}   network error          {"timeout":true}  jose times out
//   {"status":500}    that HTTP status       anything else     served raw (bad JSON)
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";

const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const LOCAL_DB_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Mirrors isLocalDatabase in src/lib/auth.ts. Runs before Next loads .env, so it
// sees only the shell's DATABASE_URL, which is also the one Next will use.
function isLocalDatabase() {
  try {
    const url = new URL(process.env.DATABASE_URL ?? "");
    const hostParams = url.searchParams.getAll("host");
    return (
      LOCAL_DB_HOSTS.has(url.hostname) &&
      hostParams.length <= 1 &&
      hostParams.every((host) => LOCAL_DB_HOSTS.has(host))
    );
  } catch {
    return false;
  }
}

const jwksFile = process.env.MOCK_GOOGLE_JWKS_FILE;

// Shapes match what jose 4's node fetch_jwks reads: once(req, "response" | "timeout"),
// response.statusCode, `for await` over Buffer chunks, and req.destroy() on timeout.
function fakeGet(callback) {
  const req = new EventEmitter();
  req.destroy = () => req;
  req.end = () => req;
  if (callback) req.once("response", callback);

  // nextTick: jose attaches its listeners synchronously after get() returns.
  process.nextTick(() => {
    let text;
    try {
      text = readFileSync(jwksFile, "utf8");
    } catch (error) {
      req.emit("error", error);
      return;
    }
    let mode = null;
    try {
      mode = JSON.parse(text);
    } catch {
      // Not JSON: served as-is below, which exercises jose's bad-JSON path.
    }

    if (mode?.outage === true) {
      const error = new Error("getaddrinfo ENOTFOUND www.googleapis.com (mock outage)");
      error.code = "ENOTFOUND";
      req.emit("error", error);
      return;
    }
    if (mode?.timeout === true) {
      req.emit("timeout");
      return;
    }

    const res = Readable.from([Buffer.from(text, "utf8")]);
    res.statusCode = typeof mode?.status === "number" ? mode.status : 200;
    res.headers = { "content-type": "application/json; charset=utf-8" };
    req.emit("response", res);
  });
  return req;
}

if (jwksFile) {
  // Never on a server that could touch live data: anyone holding the test key could sign in as anyone.
  if (process.env.NODE_ENV === "production" || !isLocalDatabase()) {
    console.warn("[mock-google-jwks] NOT active: needs NODE_ENV != production and a local DATABASE_URL in the shell");
  } else {
    const originalGet = https.get;
    https.get = function get(input, ...rest) {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : null;
      if (href !== CERTS_URL) return originalGet.call(this, input, ...rest);
      return fakeGet(rest.find((arg) => typeof arg === "function"));
    };
    // Turbopack's bundled jose reads the CommonJS object through a live getter; this
    // also covers jose loaded as an external ESM module.
    syncBuiltinESMExports();
  }
}

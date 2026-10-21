import { createHash, randomUUID } from "node:crypto";
import { after, NextResponse } from "next/server";
import { RedisUnavailableError, withRedis } from "@/lib/redis";

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;
const PENDING_TTL_SECONDS = 120;
const DONE_TTL_SECONDS = 86400;
const MAX_STORED_BODY_BYTES = 256_000;
// Past the Redis breaker window, so the follow-up runs on a recovered (or rebuilt) client.
const FOLLOW_UP_DELAY_MS = 6000;

type PendingRecord = { state: "pending"; fp: string; owner: string };
type DoneRecord = { state: "done"; fp: string; status: number; body: unknown };

export type IdempotencyClaim = {
  kind: "claimed";
  complete: (status: number, body: unknown) => Promise<void>;
  release: () => Promise<void>;
};

export type IdempotencyStart =
  | { kind: "none" }
  | { kind: "respond"; response: NextResponse }
  | IdempotencyClaim;

const NONE: IdempotencyStart = { kind: "none" };

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function parseRecord(raw: string): PendingRecord | DoneRecord | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.fp !== "string") return null;
    if (record.state === "pending" && typeof record.owner === "string") {
      return { state: "pending", fp: record.fp, owner: record.owner };
    }
    if (record.state === "done" && typeof record.status === "number") {
      return { state: "done", fp: record.fp, status: record.status, body: record.body };
    }
    return null;
  } catch {
    return null;
  }
}

function respond(status: number, body: unknown, headers?: Record<string, string>): IdempotencyStart {
  return { kind: "respond", response: NextResponse.json(body, { status, headers }) };
}

function inProgress() {
  return respond(
    409,
    { message: "This request is already being processed", code: "IDEMPOTENCY_IN_PROGRESS" },
    { "Retry-After": "1" }
  );
}

function later(task: () => Promise<unknown>) {
  const followUp = new Promise<void>((resolve) => {
    setTimeout(resolve, FOLLOW_UP_DELAY_MS).unref?.();
  })
    .then(task)
    .then(
      () => {},
      () => {}
    );
  try {
    // A serverless host may freeze the instance once the response is sent unless the work is registered.
    after(followUp);
  } catch {
    // Outside a request scope there is nothing to register with; the timer still runs on a long-lived process.
  }
}

// Removes our pending marker only if it is still ours (no EVAL in dev-redis, so GET then DEL).
async function deleteIfOwned(key: string, owner: string) {
  const raw = await withRedis((redis) => redis.get(key));
  const record = raw ? parseRecord(raw) : null;
  if (record?.state === "pending" && record.owner === owner) {
    await withRedis((redis) => redis.del(key));
  }
}

function claimHandle(key: string, fp: string, owner: string): IdempotencyClaim {
  let settled = false;

  const release = async () => {
    if (settled) return;
    settled = true;
    try {
      await withRedis((redis) => redis.del(key));
    } catch {
      // Otherwise a corrected retry would see 409 until the pending marker expires.
      later(() => deleteIfOwned(key, owner));
    }
  };

  const complete = async (status: number, body: unknown) => {
    if (settled) return;
    if (status < 200 || status >= 300) return release();

    let record: string;
    let bodyBytes: number;
    try {
      const serializedBody = JSON.stringify(body) ?? "null";
      bodyBytes = Buffer.byteLength(serializedBody);
      record = JSON.stringify({ state: "done", fp, status, body });
    } catch {
      return release();
    }
    // Oversized responses are not stored; the write already committed, so a retry may duplicate.
    if (bodyBytes > MAX_STORED_BODY_BYTES) return release();

    settled = true;
    const store = () =>
      withRedis((redis) =>
        redis.set(key, record, { condition: "XX", expiration: { type: "EX", value: DONE_TTL_SECONDS } })
      );
    try {
      await store();
    } catch {
      // Retried once after the outage; until then retries get 409 rather than a duplicate.
      later(store);
    }
  };

  return { kind: "claimed", complete, release };
}

export async function beginIdempotent(req: Request, userId: string, body: unknown): Promise<IdempotencyStart> {
  const header = req.headers.get("idempotency-key");
  if (header === null) return NONE;
  if (!KEY_PATTERN.test(header)) {
    return respond(400, { message: "Invalid Idempotency-Key" });
  }

  const key = `idem:v1:${userId}:${req.method}:${new URL(req.url).pathname}:${sha256(header)}`;
  const fp = sha256(canonicalJson(body));
  const owner = randomUUID();
  const pending = JSON.stringify({ state: "pending", fp, owner });

  // A second attempt covers a holder that released between our SET NX and GET.
  for (let attempt = 0; attempt < 2; attempt++) {
    let claimed: boolean;
    try {
      const reply = await withRedis((redis) =>
        redis.set(key, pending, { condition: "NX", expiration: { type: "EX", value: PENDING_TTL_SECONDS } })
      );
      claimed = reply === "OK";
    } catch (error) {
      // Fail open (user decision). A SET NX that failed after being sent (its own timeout, or the
      // shared client destroyed by another request's timeout) may have run; remove the marker if so.
      if (error instanceof RedisUnavailableError && error.mayHaveRun) {
        later(() => deleteIfOwned(key, owner));
      }
      return NONE;
    }
    if (claimed) return claimHandle(key, fp, owner);

    let raw: string | null;
    try {
      raw = await withRedis((redis) => redis.get(key));
    } catch {
      return inProgress();
    }
    if (raw === null) continue;

    const record = parseRecord(raw);
    if (!record) return inProgress();
    if (record.fp !== fp) {
      return respond(422, {
        message: "Idempotency-Key was already used for a different request",
        code: "IDEMPOTENCY_KEY_REUSED",
      });
    }
    if (record.state === "pending") return inProgress();
    // A null-body status can't be built with NextResponse.json.
    if (record.status === 204) {
      return { kind: "respond", response: new NextResponse(null, { status: 204, headers: { "Idempotent-Replayed": "true" } }) };
    }
    return respond(record.status, record.body, { "Idempotent-Replayed": "true" });
  }

  return inProgress();
}

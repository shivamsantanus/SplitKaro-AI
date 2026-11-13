import { createClient } from "redis";
import { logRouteError } from "@/lib/http";

export type AppRedisClient = ReturnType<typeof createClient>;

export type RedisOpOptions = {
  timeoutMs?: number;
  connectTimeoutMs?: number;
};

const REDIS_TIMEOUT_MS = 500;
// Fits a cold TLS connect to cloud Redis.
const REDIS_CONNECT_TIMEOUT_MS = 2000;
const UNHEALTHY_MS = 5000;
const LOG_INTERVAL_MS = 30000;

export class RedisUnavailableError extends Error {
  readonly timedOut: boolean;
  // The command was issued before it failed, so Redis may still have run it.
  readonly mayHaveRun: boolean;

  constructor(options: { cause?: unknown; timedOut?: boolean; mayHaveRun?: boolean } = {}) {
    super("Redis is unavailable", { cause: options.cause });
    this.name = "RedisUnavailableError";
    this.timedOut = options.timedOut ?? false;
    this.mayHaveRun = options.mayHaveRun ?? false;
  }
}

type ManagedClient = {
  client: AppRedisClient;
  abandon: () => void;
};

export type RedisSubscriber = {
  client: AppRedisClient;
  close: () => void;
};

type RedisState = {
  managed?: ManagedClient;
  connecting?: Promise<void>;
  unhealthyUntil: number;
  lastLoggedAt: number;
};

declare global {
  var __expenseAiRedisState__: RedisState | undefined;
}

// Lives on global so Next dev HMR keeps one client and one breaker.
function getState(): RedisState {
  global.__expenseAiRedisState__ ??= { unhealthyUntil: 0, lastLoggedAt: 0 };
  return global.__expenseAiRedisState__;
}

// One line per outage window, not one per call: a group mutation fans out many commands.
function logOutage(context: string, error: unknown) {
  const state = getState();
  const now = Date.now();
  if (now - state.lastLoggedAt < LOG_INTERVAL_MS) return;
  state.lastLoggedAt = now;
  logRouteError(context, error);
}

function buildClient(context: string): ManagedClient {
  const url = process.env.REDIS_URL;
  if (!url) {
    throw new RedisUnavailableError({ cause: new Error("REDIS_URL is not configured") });
  }

  let abandoned = false;
  let hasSocket = false;
  const client = createClient({
    url,
    // Commands issued while reconnecting reject at once instead of queueing and running late.
    disableOfflineQueue: true,
    socket: {
      connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
      keepAlive: true,
      reconnectStrategy: (retries) => (abandoned ? new Error("Redis client abandoned") : Math.min(retries * 100, 3000)),
    },
  });

  client.on("error", (error) => logOutage(context, error));

  const destroy = () => {
    try {
      client.destroy();
    } catch {
      // Already closed.
    }
  };
  // node-redis can't close a socket that is still being created: destroy() then only marks the client
  // closed, the socket connects anyway and nothing can close it after that. So a client given up on
  // mid-connect is destroyed once its socket exists (a failed connect ends via reconnectStrategy).
  client.on("connect", () => {
    hasSocket = true;
    if (abandoned) destroy();
  });
  client.on("reconnecting", () => {
    hasSocket = false;
  });

  return {
    client,
    abandon: () => {
      abandoned = true;
      if (client.isOpen && !client.isReady && !hasSocket) return;
      destroy();
    },
  };
}

function retire(managed: ManagedClient) {
  const state = getState();
  if (state.managed === managed) {
    state.managed = undefined;
    state.connecting = undefined;
  }
  managed.abandon();
}

function markUnhealthy() {
  getState().unhealthyUntil = Date.now() + UNHEALTHY_MS;
}

const TIMED_OUT = Symbol("redis-timeout");
const TIMEOUT_STEP_MS = 100;
// Allowed scheduling jitter per step before a late tick counts as this process stalling.
const STALL_JITTER_MS = 20;
const MAX_WALL_FACTOR = 3;

export async function raceTimeout<T>(work: Promise<T>, ms: number, maxWallMs = ms * MAX_WALL_FACTOR): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    const start = performance.now();
    let stalled = 0;
    let expected = start;
    // Only time Redis could have answered counts: event-loop stalls in this process (a dev compile,
    // a burst of CPU work) are excluded, so they can't trip the breaker for every caller. The wall
    // clock is still capped. The final setImmediate runs after the I/O poll phase, so a reply that
    // arrived during a stall is read before the op is declared timed out.
    const tick = () => {
      const now = performance.now();
      stalled += Math.max(0, now - expected - STALL_JITTER_MS);
      const effective = now - start - stalled;
      if (effective >= ms || now - start >= maxWallMs) {
        setImmediate(() => resolve(TIMED_OUT));
        return;
      }
      const delay = Math.min(TIMEOUT_STEP_MS, ms - effective);
      expected = now + delay;
      timer = setTimeout(tick, delay);
    };
    tick();
  });
  // The loser of the race may still reject later; that must not surface as an unhandled rejection.
  work.catch(() => {});
  try {
    const result = await Promise.race([work, timeout]);
    if (result === TIMED_OUT) {
      throw new RedisUnavailableError({ timedOut: true });
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function startConnect(managed: ManagedClient, connectTimeoutMs: number): Promise<void> {
  const state = getState();
  const connecting = raceTimeout(managed.client.connect(), connectTimeoutMs).then(
    () => {
      if (state.connecting === connecting) state.connecting = undefined;
    },
    (error: unknown) => {
      if (state.connecting === connecting) state.connecting = undefined;
      logOutage("Redis connect error", error);
      markUnhealthy();
      retire(managed);
      throw error;
    }
  );
  state.connecting = connecting;
  return connecting;
}

async function readyClient(connectTimeoutMs: number): Promise<{ managed: ManagedClient; client: AppRedisClient }> {
  const state = getState();
  if (state.managed?.client.isReady) {
    return { managed: state.managed, client: state.managed.client };
  }
  if (Date.now() < state.unhealthyUntil) {
    throw new RedisUnavailableError();
  }

  state.managed ??= buildClient("Redis client error");
  const managed = state.managed;
  if (managed.client.isReady) {
    return { managed, client: managed.client };
  }

  let connecting = state.connecting;
  if (!connecting) {
    // Open but not ready and no connect of ours in flight: the client is reconnecting after a drop.
    if (managed.client.isOpen) {
      throw new RedisUnavailableError();
    }
    connecting = startConnect(managed, connectTimeoutMs);
  }

  await raceTimeout(connecting, connectTimeoutMs);
  if (!managed.client.isReady) {
    throw new RedisUnavailableError();
  }
  return { managed, client: managed.client };
}

export async function withRedis<T>(
  op: (client: AppRedisClient) => Promise<T>,
  { timeoutMs = REDIS_TIMEOUT_MS, connectTimeoutMs = REDIS_CONNECT_TIMEOUT_MS }: RedisOpOptions = {}
): Promise<T> {
  let ready: { managed: ManagedClient; client: AppRedisClient };
  try {
    ready = await readyClient(connectTimeoutMs);
  } catch (error) {
    throw error instanceof RedisUnavailableError ? error : new RedisUnavailableError({ cause: error });
  }

  try {
    return await raceTimeout(
      Promise.resolve().then(() => op(ready.client)),
      timeoutMs
    );
  } catch (error) {
    if (error instanceof RedisUnavailableError && error.timedOut) {
      // A command already written to a stalled socket can still run whenever the link recovers
      // (a late SET NX or INCR). Destroying the client kills that socket and its queue instead.
      logOutage("Redis operation timed out", error);
      markUnhealthy();
      retire(ready.managed);
      throw new RedisUnavailableError({ timedOut: true, mayHaveRun: true });
    }
    logOutage("Redis operation error", error);
    // Includes commands of other requests flushed when a timed-out op destroyed the shared client.
    throw new RedisUnavailableError({ cause: error, mayHaveRun: true });
  }
}

export function redisFailOpen<T>(
  op: (client: AppRedisClient) => Promise<T>,
  fallback: T,
  options?: RedisOpOptions
): Promise<T> {
  return withRedis(op, options).catch(() => fallback);
}

// Only the connect is bounded here; callers issuing raw commands should prefer withRedis.
export async function ensureRedis(): Promise<AppRedisClient> {
  return withRedis(async (client) => client);
}

export async function createRedisSubscriber(
  signal?: AbortSignal,
  connectTimeoutMs = REDIS_CONNECT_TIMEOUT_MS
): Promise<RedisSubscriber> {
  if (signal?.aborted) {
    throw new RedisUnavailableError({ cause: new Error("Aborted") });
  }

  const managed = buildClient("Redis subscriber error");
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new RedisUnavailableError({ cause: new Error("Aborted") }));
    signal?.addEventListener("abort", onAbort, { once: true });
  });

  try {
    // The SSE response waits on this connect, so a stall in this process may stretch it only so far.
    await raceTimeout(Promise.race([managed.client.connect(), aborted]), connectTimeoutMs, connectTimeoutMs * 1.5);
    if (!managed.client.isReady) {
      throw new RedisUnavailableError();
    }
  } catch (error) {
    managed.abandon();
    throw error instanceof RedisUnavailableError ? error : new RedisUnavailableError({ cause: error });
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }

  return { client: managed.client, close: managed.abandon };
}

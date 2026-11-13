import prisma from "@/lib/prisma";
import {
  RedisUnavailableError,
  createRedisSubscriber,
  raceTimeout,
  redisFailOpen,
  type RedisSubscriber,
} from "@/lib/redis";
import { logRouteError } from "@/lib/http";
import { isLocalDatabase } from "@/lib/local-database";

type RealtimeEvent = {
  type: string;
  groupId?: string;
  userId?: string;
  timestamp: string;
};

type RealtimeDetails = Partial<Omit<RealtimeEvent, "type" | "timestamp">>;

const SUBSCRIBE_TIMEOUT_MS = 2000;
const RECONNECT_LATER_MS = 15000;
const RECONNECT_MS = 3000;
const DEFAULT_REVALIDATE_MS = 60000;
const MIN_REVALIDATE_MS = 1000;
// After a failed subscriber connect, streams answer "reconnect later" at once for this long
// instead of each starting another connect against a Redis that just refused one.
const CONNECT_RETRY_AFTER_MS = 1000;
const REUSE_CHECK_AFTER_MS = 10000;
const DEFAULT_IDLE_CLOSE_MS = 30000;

// "revoked": the mobile session is gone or expired; "gone": the user row is gone or a placeholder.
export type RealtimeRevalidation = "revoked" | "gone" | null;

export type RealtimeStreamOptions = {
  expiresAtMs?: number;
  revalidate?: () => Promise<RealtimeRevalidation>;
};

function testOverridesAllowed() {
  return process.env.NODE_ENV !== "production" && isLocalDatabase();
}

// The override exists for the e2e suite; production always uses the default.
function revalidateIntervalMs() {
  const override = Number(process.env.REALTIME_REVALIDATE_MS);
  if (testOverridesAllowed() && Number.isFinite(override) && override > 0) {
    return Math.max(MIN_REVALIDATE_MS, override);
  }
  return DEFAULT_REVALIDATE_MS;
}

function idleCloseMs() {
  const override = Number(process.env.REALTIME_SUBSCRIBER_IDLE_MS);
  if (testOverridesAllowed() && Number.isFinite(override) && override > 0) return override;
  return DEFAULT_IDLE_CLOSE_MS;
}

function reuseCheckAfterMs() {
  const override = Number(process.env.REALTIME_SUBSCRIBER_CHECK_MS);
  if (testOverridesAllowed() && Number.isFinite(override) && override > 0) return override;
  return REUSE_CHECK_AFTER_MS;
}

// One Redis subscriber connection per server process, shared by every open stream (Redis
// connections are capped per plan). Channels are ref-counted: SUBSCRIBE when the first stream
// wants a channel, UNSUBSCRIBE when the last one leaves, and each stream only sees its own channels.
type StreamListener = {
  onMessage: (message: string, channel: string) => void;
  onLost: () => void;
};

type ChannelState = {
  listeners: Set<StreamListener>;
  subscribed: boolean;
  // At most one SUBSCRIBE/UNSUBSCRIBE in flight per channel; it loops until Redis matches `listeners`.
  op: Promise<void> | null;
};

type SharedSubscriber = {
  subscription: RedisSubscriber;
  dispatch: (message: string, channel: string) => void;
  channels: Map<string, ChannelState>;
  streams: Set<StreamListener>;
  dead: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
  lastReplyAt: number;
  check?: Promise<void>;
};

type SubscriberState = {
  shared?: SharedSubscriber;
  connecting?: Promise<SharedSubscriber>;
  retryAfter: number;
};

declare global {
  var __expenseAiRealtimeSubscriber__: SubscriberState | undefined;
}

// Lives on global so Next dev HMR keeps one subscriber connection.
function getSubscriberState(): SubscriberState {
  global.__expenseAiRealtimeSubscriber__ ??= { retryAfter: 0 };
  return global.__expenseAiRealtimeSubscriber__;
}

// Events published while the connection is down are lost, so every attached stream ends and its
// client reconnects (and refetches); the next stream opens a fresh connection.
function failShared(shared: SharedSubscriber) {
  if (shared.dead) return;
  shared.dead = true;
  clearTimeout(shared.idleTimer);
  const state = getSubscriberState();
  if (state.shared === shared) state.shared = undefined;
  // destroy(), not QUIT/UNSUBSCRIBE: those would queue behind a stalled or dead socket.
  shared.subscription.close();
  const streams = [...shared.streams];
  shared.streams.clear();
  shared.channels.clear();
  for (const stream of streams) stream.onLost();
}

function scheduleIdleClose(shared: SharedSubscriber) {
  if (shared.dead || shared.streams.size) return;
  clearTimeout(shared.idleTimer);
  shared.idleTimer = setTimeout(() => {
    if (!shared.streams.size) failShared(shared);
  }, idleCloseMs());
  shared.idleTimer.unref?.();
}

function syncChannel(shared: SharedSubscriber, channel: string): Promise<void> {
  const entry = shared.channels.get(channel);
  if (!entry) return Promise.resolve();
  if (entry.op) return entry.op;

  const client = shared.subscription.client;
  const run = async () => {
    try {
      // Re-checked after every reply: a stream may join while an UNSUBSCRIBE is in flight (or
      // leave during a SUBSCRIBE), and must not be left deaf (or subscribed) when it settles.
      while ((entry.listeners.size > 0) !== entry.subscribed) {
        if (shared.dead) throw new RedisUnavailableError();
        const want = entry.listeners.size > 0;
        // Replies are in order, so one this late means the shared connection is stalled for every stream.
        await raceTimeout(
          want ? client.subscribe(channel, shared.dispatch) : client.unsubscribe(channel, shared.dispatch),
          SUBSCRIBE_TIMEOUT_MS
        );
        entry.subscribed = want;
        shared.lastReplyAt = Date.now();
      }
    } catch (error) {
      // Redis and this map would disagree from here on, so start over on a fresh connection.
      failShared(shared);
      throw error;
    } finally {
      entry.op = null;
      if (!entry.subscribed && entry.listeners.size === 0 && shared.channels.get(channel) === entry) {
        shared.channels.delete(channel);
      }
    }
  };
  // Started on a later microtask, so `entry.op` is set before `run` can reach its finally.
  const op = Promise.resolve().then(run);
  entry.op = op;
  op.catch(() => {});
  return op;
}

function removeListener(shared: SharedSubscriber, channel: string, listener: StreamListener) {
  const entry = shared.channels.get(channel);
  if (!entry) return;
  entry.listeners.delete(listener);
  if (entry.listeners.size === 0) void syncChannel(shared, channel).catch(() => {});
}

function connectShared(): Promise<SharedSubscriber> {
  const state = getSubscriberState();
  if (state.connecting) return state.connecting;
  if (Date.now() < state.retryAfter) return Promise.reject(new RedisUnavailableError());

  // Not tied to one request's signal: other streams may be waiting on the same connect.
  const connecting = createRedisSubscriber().then(
    (subscription) => {
      const shared: SharedSubscriber = {
        subscription,
        channels: new Map(),
        streams: new Set(),
        dead: false,
        lastReplyAt: Date.now(),
        dispatch: (message, channel) => {
          shared.lastReplyAt = Date.now();
          const entry = shared.channels.get(channel);
          if (!entry) return;
          // Copied: a listener may unsubscribe (GROUP_DELETED) while we iterate.
          for (const listener of [...entry.listeners]) {
            try {
              listener.onMessage(message, channel);
            } catch (error) {
              // A throw here would reach node-redis's reply decoder and break it for every stream.
              logRouteError("Realtime listener error:", error);
            }
          }
        },
      };
      const lost = () => failShared(shared);
      subscription.client.once("reconnecting", lost);
      subscription.client.once("end", lost);
      if (state.connecting === connecting) state.connecting = undefined;
      state.shared = shared;
      scheduleIdleClose(shared);
      return shared;
    },
    (error: unknown) => {
      if (state.connecting === connecting) state.connecting = undefined;
      state.retryAfter = Date.now() + CONNECT_RETRY_AFTER_MS;
      throw error;
    }
  );
  state.connecting = connecting;
  connecting.catch(() => {});
  return connecting;
}

// Each waiter can give up on its own; the shared connect itself is bounded by createRedisSubscriber.
async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) throw new RedisUnavailableError({ cause: new Error("Aborted") });
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new RedisUnavailableError({ cause: new Error("Aborted") }));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

type RealtimeSubscription = {
  onMessage: (handler: (message: string, channel: string) => void) => void;
  // Called at most once, when the shared connection is lost; also later if it already was.
  onLost: (handler: () => void) => void;
  subscribe: (channels: string[]) => Promise<void>;
  unsubscribe: (channel: string) => void;
  release: () => void;
};

// Never rejects: a PING that fails or goes unanswered drops the connection, so the caller opens a fresh one.
function checkShared(shared: SharedSubscriber): Promise<void> {
  shared.check ??= raceTimeout(shared.subscription.client.ping(), SUBSCRIBE_TIMEOUT_MS)
    .then(
      () => {
        shared.lastReplyAt = Date.now();
      },
      () => failShared(shared)
    )
    .finally(() => {
      shared.check = undefined;
    });
  return shared.check;
}

async function openRealtimeSubscription(signal?: AbortSignal): Promise<RealtimeSubscription> {
  const state = getSubscriberState();
  let shared = state.shared;
  // isReady stays true on a half-open socket, and channels another stream already holds need no round
  // trip, so a reconnecting client could attach to a dead connection and stay deaf. Ping a quiet one first.
  if (shared && !shared.dead && Date.now() - shared.lastReplyAt > reuseCheckAfterMs()) {
    await untilAborted(checkShared(shared), signal);
  }
  if (!shared || shared.dead || !shared.subscription.client.isReady) {
    if (shared) failShared(shared);
    shared = await untilAborted(connectShared(), signal);
  }
  if (shared.dead) throw new RedisUnavailableError();
  const owner = shared;

  const own = new Set<string>();
  let released = false;
  let lost = false;
  let lostHandler: (() => void) | null = null;
  const listener: StreamListener = {
    onMessage: () => {},
    onLost: () => {
      lost = true;
      released = true;
      own.clear();
      lostHandler?.();
    },
  };
  owner.streams.add(listener);
  clearTimeout(owner.idleTimer);

  return {
    onMessage: (handler) => {
      listener.onMessage = handler;
    },
    onLost: (handler) => {
      lostHandler = handler;
      if (lost) queueMicrotask(handler);
    },
    subscribe: (channels) => {
      if (released) return Promise.reject(new RedisUnavailableError());
      const ops: Promise<void>[] = [];
      for (const channel of channels) {
        own.add(channel);
        let entry = owner.channels.get(channel);
        if (!entry) {
          entry = { listeners: new Set(), subscribed: false, op: null };
          owner.channels.set(channel, entry);
        }
        entry.listeners.add(listener);
        ops.push(syncChannel(owner, channel));
      }
      return Promise.all(ops).then(() => undefined);
    },
    unsubscribe: (channel) => {
      if (released || !own.delete(channel)) return;
      removeListener(owner, channel, listener);
    },
    release: () => {
      if (released) return;
      released = true;
      owner.streams.delete(listener);
      for (const channel of own) removeListener(owner, channel, listener);
      own.clear();
      scheduleIdleClose(owner);
    },
  };
}

// Local e2e only: lets a test prove the listener maps drain back to zero.
export function realtimeSubscriberStats() {
  if (!testOverridesAllowed()) return null;
  const state = getSubscriberState();
  const shared = state.shared;
  let listeners = 0;
  let pendingOps = 0;
  for (const entry of shared?.channels.values() ?? []) {
    listeners += entry.listeners.size;
    if (entry.op) pendingOps++;
  }
  return {
    connected: Boolean(shared && !shared.dead),
    connecting: Boolean(state.connecting),
    streams: shared?.streams.size ?? 0,
    channels: shared?.channels.size ?? 0,
    subscribedChannels: [...(shared?.channels.values() ?? [])].filter((entry) => entry.subscribed).length,
    listeners,
    pendingOps,
  };
}

// Jitter keeps streams opened together (e.g. after a deploy) from re-validating in lockstep.
function nextTickDelay(intervalMs: number) {
  return Math.round(intervalMs * (0.85 + Math.random() * 0.3));
}

function formatSseMessage(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// EventSource treats a non-200 answer as fatal, so an outage answers 200 with a reconnect hint and closes.
const RECONNECT_LATER_FRAME = `retry: ${RECONNECT_LATER_MS}\n: realtime unavailable\n\n`;
// A retry value lasts for the EventSource's lifetime, so a healthy stream resets the outage one.
const CONNECTED_FRAME = `retry: ${RECONNECT_MS}\n${formatSseMessage("connected", { ok: true })}`;

function getUserChannel(userId: string) {
  return `user:${userId}`;
}

function getGroupChannel(groupId: string) {
  return `group:${groupId}`;
}

export function reconnectLaterStream() {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(RECONNECT_LATER_FRAME));
      controller.close();
    },
  });
}

export async function createRealtimeStream(
  userId: string,
  signal?: AbortSignal,
  options: RealtimeStreamOptions = {}
) {
  const expiresAtMs = options.expiresAtMs ?? Number.POSITIVE_INFINITY;
  const revalidate = options.revalidate;
  const intervalMs = revalidateIntervalMs();
  const encoder = new TextEncoder();
  const subscriptionPromise = openRealtimeSubscription(signal);
  // Handled below; this only keeps a failed connect from surfacing as an unhandled rejection.
  subscriptionPromise.catch(() => {});

  let memberships: { groupId: string }[];
  try {
    memberships = await prisma.groupMember.findMany({
      where: { userId },
      select: { groupId: true },
    });
  } catch (error) {
    // The stream never starts, so nothing else would detach it from the shared subscriber.
    void subscriptionPromise.then((subscription) => subscription.release(), () => {});
    logRouteError("Realtime membership load error:", error);
    return reconnectLaterStream();
  }

  let subscription: RealtimeSubscription;
  try {
    subscription = await subscriptionPromise;
  } catch {
    return reconnectLaterStream();
  }

  const userChannel = getUserChannel(userId);
  // Kept in sync with membership changes announced on the user's own channel.
  const groupChannels = new Set(memberships.map((membership) => getGroupChannel(membership.groupId)));
  let cleanupPromise: Promise<void> | null = null;
  let cleanupHandler: (() => Promise<void>) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;

      const safeEnqueue = (payload: string) => {
        try {
          controller.enqueue(encoder.encode(payload));
        } catch {
          void cleanup();
        }
      };

      const closeConnection = () => {
        if (closed) {
          return;
        }

        closed = true;

        try {
          controller.close();
        } catch {
          // Stream may already be closed when abort fires.
        }
      };

      const heartbeat = setInterval(() => {
        safeEnqueue(formatSseMessage("ping", { timestamp: new Date().toISOString() }));
      }, 15000);
      let revalidateTimer: ReturnType<typeof setTimeout> | undefined;

      let connectedSent = false;

      // Detaching never waits on Redis: the shared subscriber sends any UNSUBSCRIBE in the background.
      const cleanup = () => {
        if (cleanupPromise) {
          return cleanupPromise;
        }

        cleanupPromise = (async () => {
          clearInterval(heartbeat);
          clearTimeout(revalidateTimer);
          signal?.removeEventListener("abort", abortHandler);
          subscription.release();
          closeConnection();
        })();

        return cleanupPromise;
      };
      cleanupHandler = cleanup;

      // Membership events published while the subscriber reconnects are lost, so end the stream
      // and let the client reconnect through the subscribe-and-reconcile path. Before `connected`
      // this is still the connect failing, which answers "reconnect later" like any other.
      subscription.onLost(() => {
        if (!connectedSent && !cleanupPromise) safeEnqueue(RECONNECT_LATER_FRAME);
        void cleanup();
      });

      const abortHandler = () => {
        void cleanup();
      };
      signal?.addEventListener("abort", abortHandler);
      if (signal?.aborted) {
        await cleanup();
        return;
      }

      const decidedByEvent = new Set<string>();
      // Updates wait for the reconcile below, so a group the user just left is never forwarded.
      let pending: { channel: string; event: RealtimeEvent; always: boolean }[] | null = [];

      const dropGroupChannel = (groupChannel: string) => {
        decidedByEvent.add(groupChannel);
        if (groupChannels.delete(groupChannel)) {
          subscription.unsubscribe(groupChannel);
        }
      };

      const onMessage = (message: string, channel: string) => {
        let event: RealtimeEvent | null;
        try {
          event = JSON.parse(message) as RealtimeEvent | null;
        } catch {
          return;
        }
        if (!event || typeof event !== "object" || cleanupPromise) {
          return;
        }

        // Defensive: the shared subscriber only dispatches channels this stream still holds.
        if (channel !== userChannel && !groupChannels.has(channel)) {
          return;
        }

        let always = channel === userChannel;

        if (channel === userChannel && typeof event.groupId === "string") {
          const groupChannel = getGroupChannel(event.groupId);

          if (event.type === "MEMBER_LEFT" || event.type === "MEMBER_REMOVED" || event.type === "GROUP_DELETED") {
            dropGroupChannel(groupChannel);
          } else if (event.type === "MEMBER_ADDED" || event.type === "GROUP_CREATED") {
            decidedByEvent.add(groupChannel);
            if (!groupChannels.has(groupChannel)) {
              groupChannels.add(groupChannel);
              void subscription.subscribe([groupChannel]).catch(() => {
                groupChannels.delete(groupChannel);
              });
            }
          }
        } else if (channel !== userChannel && event.type === "GROUP_DELETED") {
          // The deletion itself is still forwarded; anything published on the dead channel after it is not.
          dropGroupChannel(channel);
          always = true;
        }

        if (pending) {
          pending.push({ channel, event, always });
          return;
        }
        safeEnqueue(formatSseMessage("update", event));
      };
      subscription.onMessage(onMessage);

      // Publishers commit before publishing, so a re-read after the SUBSCRIBE ack sees every
      // membership change whose event was missed; a live event decided after the re-read began wins.
      const reconcileMemberships = async (): Promise<boolean> => {
        decidedByEvent.clear();
        let current: Set<string>;
        try {
          const rows = await prisma.groupMember.findMany({ where: { userId }, select: { groupId: true } });
          current = new Set(rows.map((row) => getGroupChannel(row.groupId)));
        } catch (error) {
          logRouteError("Realtime membership reconcile error:", error);
          return false;
        }
        if (cleanupPromise) {
          return false;
        }

        for (const channel of [...groupChannels]) {
          if (!current.has(channel) && !decidedByEvent.has(channel)) {
            groupChannels.delete(channel);
            subscription.unsubscribe(channel);
          }
        }
        for (const channel of current) {
          if (!groupChannels.has(channel) && !decidedByEvent.has(channel)) {
            groupChannels.add(channel);
            void subscription.subscribe([channel]).catch(() => {
              groupChannels.delete(channel);
            });
          }
        }
        return true;
      };

      try {
        // Bounded per stream too: a stream queued behind another's UNSUBSCRIBE waits for two replies.
        await raceTimeout(
          subscription.subscribe([userChannel, ...groupChannels]),
          SUBSCRIBE_TIMEOUT_MS,
          SUBSCRIBE_TIMEOUT_MS * 1.5
        );
      } catch {
        if (!cleanupPromise) safeEnqueue(RECONNECT_LATER_FRAME);
        await cleanup();
        return;
      }

      // A DB failure is not an auth verdict: back the reconnect off instead of asking for a re-login.
      const endWithRetryLater = async () => {
        if (!cleanupPromise) safeEnqueue(RECONNECT_LATER_FRAME);
        await cleanup();
      };

      if (!(await reconcileMemberships())) {
        await endWithRetryLater();
        return;
      }

      connectedSent = true;
      safeEnqueue(CONNECTED_FRAME);
      const held = pending;
      pending = null;
      for (const { channel, event, always } of held) {
        if (always || groupChannels.has(channel)) {
          safeEnqueue(formatSseMessage("update", event));
        }
      }

      const endWithReauth = async (reason: "expired" | "revoked" | "gone") => {
        if (!cleanupPromise) safeEnqueue(formatSseMessage("reauth", { reason }));
        await cleanup();
      };

      // Auth was only checked at connect: each tick re-checks the credential and re-runs the
      // membership reconcile, which also repairs a lost MEMBER_ADDED/REMOVED publish.
      const tick = async () => {
        revalidateTimer = undefined;
        if (cleanupPromise) return;

        // Compared on every tick rather than timed: a 30-day cookie exp overflows setTimeout.
        if (Date.now() >= expiresAtMs) {
          await endWithReauth("expired");
          return;
        }

        let verdict: RealtimeRevalidation = null;
        if (revalidate) {
          try {
            verdict = await revalidate();
          } catch (error) {
            // Not an auth verdict: close with a retry hint and let the reconnect re-authenticate.
            logRouteError("Realtime revalidation error:", error);
            await endWithRetryLater();
            return;
          }
        }
        if (cleanupPromise) return;
        if (verdict) {
          await endWithReauth(verdict);
          return;
        }

        if (!(await reconcileMemberships())) {
          await endWithRetryLater();
          return;
        }
        scheduleTick();
      };

      // A chained timeout rather than setInterval, so a slow tick can never overlap the next one.
      // A credential expiring before the next tick gets one at its exp instead.
      const scheduleTick = () => {
        if (cleanupPromise) return;
        const delay = Math.min(nextTickDelay(intervalMs), Math.max(0, expiresAtMs - Date.now()));
        revalidateTimer = setTimeout(() => {
          void tick();
        }, delay);
      };
      scheduleTick();
    },
    async cancel() {
      if (cleanupHandler) {
        await cleanupHandler();
      }
    },
  });

  return stream;
}

export async function publishUserEvent(userId: string, type: string, details?: Omit<RealtimeDetails, "userId">) {
  const event: RealtimeEvent = {
    type,
    userId,
    ...details,
    timestamp: new Date().toISOString(),
  };
  return redisFailOpen(async (redis) => {
    await redis.publish(getUserChannel(userId), JSON.stringify(event));
    return true;
  }, false);
}

export async function publishGroupEvent(groupId: string, type: string, details?: Omit<RealtimeDetails, "groupId">) {
  const event: RealtimeEvent = {
    type,
    groupId,
    ...details,
    timestamp: new Date().toISOString(),
  };
  return redisFailOpen(async (redis) => {
    await redis.publish(getGroupChannel(groupId), JSON.stringify(event));
    return true;
  }, false);
}

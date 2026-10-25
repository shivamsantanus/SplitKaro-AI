import prisma from "@/lib/prisma";
import { createRedisSubscriber, redisFailOpen, type RedisSubscriber } from "@/lib/redis";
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

// "revoked": the mobile session is gone or expired; "gone": the user row is gone or a placeholder.
export type RealtimeRevalidation = "revoked" | "gone" | null;

export type RealtimeStreamOptions = {
  expiresAtMs?: number;
  revalidate?: () => Promise<RealtimeRevalidation>;
};

// The override exists for the e2e suite; production always uses the default.
function revalidateIntervalMs() {
  const override = Number(process.env.REALTIME_REVALIDATE_MS);
  if (process.env.NODE_ENV !== "production" && isLocalDatabase() && Number.isFinite(override) && override > 0) {
    return Math.max(MIN_REVALIDATE_MS, override);
  }
  return DEFAULT_REVALIDATE_MS;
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

async function withinMs<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Realtime subscribe timed out")), ms);
  });
  work.catch(() => {});
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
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
  const subscriberPromise = createRedisSubscriber(signal);
  // Handled below; this only keeps a failed connect from surfacing as an unhandled rejection.
  subscriberPromise.catch(() => {});

  let memberships: { groupId: string }[];
  try {
    memberships = await prisma.groupMember.findMany({
      where: { userId },
      select: { groupId: true },
    });
  } catch (error) {
    // The stream never starts, so nothing else would close the subscriber connection.
    void subscriberPromise.then((subscription) => subscription.close(), () => {});
    logRouteError("Realtime membership load error:", error);
    return reconnectLaterStream();
  }

  let subscription: RedisSubscriber;
  try {
    subscription = await subscriberPromise;
  } catch {
    return reconnectLaterStream();
  }
  const subscriber = subscription.client;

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

      // destroy() rather than unsubscribe/quit: those queue behind a stalled or dead socket and
      // would keep the HTTP stream open; closing the connection drops every subscription anyway.
      const cleanup = () => {
        if (cleanupPromise) {
          return cleanupPromise;
        }

        cleanupPromise = (async () => {
          clearInterval(heartbeat);
          clearTimeout(revalidateTimer);
          signal?.removeEventListener("abort", abortHandler);
          subscription.close();
          closeConnection();
        })();

        return cleanupPromise;
      };
      cleanupHandler = cleanup;

      // Membership events published while the subscriber reconnects are lost, so end the stream
      // and let the client reconnect through the subscribe-and-reconcile path.
      const onConnectionLost = () => {
        void cleanup();
      };
      subscriber.once("reconnecting", onConnectionLost);
      subscriber.once("end", onConnectionLost);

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
          // Passing the listener marks the channel as unsubscribing in node-redis, so a
          // re-add before the UNSUBSCRIBE reply sends a real SUBSCRIBE instead of being dropped.
          void subscriber.unsubscribe(groupChannel, onMessage).catch(() => {});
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

        // Also drops group events that arrive before an UNSUBSCRIBE is acknowledged.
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
              void subscriber.subscribe(groupChannel, onMessage).catch(() => {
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
            void subscriber.unsubscribe(channel, onMessage).catch(() => {});
          }
        }
        for (const channel of current) {
          if (!groupChannels.has(channel) && !decidedByEvent.has(channel)) {
            groupChannels.add(channel);
            void subscriber.subscribe(channel, onMessage).catch(() => {
              groupChannels.delete(channel);
            });
          }
        }
        return true;
      };

      try {
        await withinMs(subscriber.subscribe([userChannel, ...groupChannels], onMessage), SUBSCRIBE_TIMEOUT_MS);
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

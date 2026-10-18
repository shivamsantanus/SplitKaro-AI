import prisma from "@/lib/prisma";
import { createRedisSubscriber, ensureRedis } from "@/lib/redis";
import { logRouteError } from "@/lib/http";

type RealtimeEvent = {
  type: string;
  groupId?: string;
  userId?: string;
  timestamp: string;
};

function formatSseMessage(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function getUserChannel(userId: string) {
  return `user:${userId}`;
}

function getGroupChannel(groupId: string) {
  return `group:${groupId}`;
}

export async function createRealtimeStream(userId: string, signal?: AbortSignal) {
  const encoder = new TextEncoder();
  const subscriberPromise = createRedisSubscriber();
  let memberships: { groupId: string }[];
  try {
    memberships = await prisma.groupMember.findMany({
      where: { userId },
      select: { groupId: true },
    });
  } catch (error) {
    // The stream never starts, so nothing else would close the subscriber connection.
    void subscriberPromise.then((client) => client.quit()).catch(() => {});
    throw error;
  }
  const subscriber = await subscriberPromise;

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

      const cleanup = () => {
        if (cleanupPromise) {
          return cleanupPromise;
        }

        cleanupPromise = (async () => {
          clearInterval(heartbeat);
          signal?.removeEventListener("abort", abortHandler);

          if (subscriber.isOpen) {
            try {
              await subscriber.unsubscribe();
            } catch (error) {
              logRouteError("Realtime unsubscribe error:", error);
            }

            try {
              await subscriber.quit();
            } catch (error) {
              logRouteError("Realtime subscriber close error:", error);
            }
          }

          closeConnection();
        })();

        return cleanupPromise;
      };
      cleanupHandler = cleanup;

      // Membership events published while the subscriber reconnects are lost, so end the stream
      // and let the client reconnect through the subscribe-and-reconcile path. destroy() because
      // unsubscribe/quit would queue behind the dead socket.
      const onConnectionLost = () => {
        if (cleanupPromise) return;
        cleanupPromise = (async () => {
          clearInterval(heartbeat);
          signal?.removeEventListener("abort", abortHandler);
          try {
            subscriber.destroy();
          } catch {
            // Already torn down.
          }
          closeConnection();
        })();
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
      let pending: { channel: string; event: RealtimeEvent }[] | null = [];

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

        if (channel === userChannel && typeof event.groupId === "string") {
          const groupChannel = getGroupChannel(event.groupId);

          if (event.type === "MEMBER_LEFT" || event.type === "MEMBER_REMOVED") {
            decidedByEvent.add(groupChannel);
            if (groupChannels.delete(groupChannel)) {
              // Passing the listener marks the channel as unsubscribing in node-redis, so a
              // re-add before the UNSUBSCRIBE reply sends a real SUBSCRIBE instead of being dropped.
              void subscriber.unsubscribe(groupChannel, onMessage).catch(() => {});
            }
          } else if (event.type === "MEMBER_ADDED") {
            decidedByEvent.add(groupChannel);
            if (!groupChannels.has(groupChannel)) {
              groupChannels.add(groupChannel);
              void subscriber.subscribe(groupChannel, onMessage).catch(() => {
                groupChannels.delete(groupChannel);
              });
            }
          }
        }

        if (pending) {
          pending.push({ channel, event });
          return;
        }
        safeEnqueue(formatSseMessage("update", event));
      };

      await subscriber.subscribe([userChannel, ...groupChannels], onMessage);

      // Membership events published between the first read and the SUBSCRIBE ack were lost;
      // publishers commit before publishing, so one re-read now sees every such change.
      let current: Set<string>;
      try {
        const rows = await prisma.groupMember.findMany({ where: { userId }, select: { groupId: true } });
        current = new Set(rows.map((row) => getGroupChannel(row.groupId)));
      } catch (error) {
        logRouteError("Realtime membership reconcile error:", error);
        await cleanup();
        return;
      }
      if (cleanupPromise) {
        return;
      }

      // A live event decided after the re-read began is newer than the snapshot, so it wins.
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

      safeEnqueue(formatSseMessage("connected", { ok: true }));
      const held = pending;
      pending = null;
      for (const { channel, event } of held) {
        if (channel === userChannel || groupChannels.has(channel)) {
          safeEnqueue(formatSseMessage("update", event));
        }
      }
    },
    async cancel() {
      if (cleanupHandler) {
        await cleanupHandler();
      }
    },
  });

  return stream;
}

export async function publishUserEvent(
  userId: string,
  type: string,
  details?: Partial<Omit<RealtimeEvent, "type" | "userId" | "timestamp">>
) {
  const event: RealtimeEvent = {
    type,
    userId,
    ...details,
    timestamp: new Date().toISOString(),
  };
  const redis = await ensureRedis();
  await redis.publish(getUserChannel(userId), JSON.stringify(event));
}

export async function publishGroupEvent(groupId: string, type: string) {
  const event: RealtimeEvent = {
    type,
    groupId,
    timestamp: new Date().toISOString(),
  };
  const redis = await ensureRedis();
  await redis.publish(getGroupChannel(groupId), JSON.stringify(event));
}

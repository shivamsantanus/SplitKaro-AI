import { redisFailOpen } from "@/lib/redis";

// Longer than any cache TTL (insights: 3 h), so an expired counter can never revive a live entry.
const GENERATION_TTL_SECONDS = 30 * 86400;

export async function getCache<T>(key: string): Promise<T | null> {
  const value = await redisFailOpen((redis) => redis.get(key), null);
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function setCache(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  let payload: string;
  try {
    payload = JSON.stringify(value);
  } catch {
    return;
  }
  await redisFailOpen(async (redis) => {
    await redis.set(key, payload, { expiration: { type: "EX", value: ttlSeconds } });
  }, undefined);
}

export async function deleteCache(keys: string | string[]): Promise<void> {
  const list = typeof keys === "string" ? [keys] : keys;
  if (list.length === 0) return;
  await redisFailOpen(async (redis) => {
    await redis.del(list);
  }, undefined);
}

export async function bumpCacheGeneration(keys: string | string[]): Promise<void> {
  const list = typeof keys === "string" ? [keys] : keys;
  if (list.length === 0) return;
  await redisFailOpen(async (redis) => {
    const multi = redis.multi();
    for (const key of list) {
      multi.incr(key).expire(key, GENERATION_TTL_SECONDS);
    }
    await multi.exec();
  }, undefined);
}

// "0" when the counter was never bumped; null when Redis can't be read, meaning "skip the cache".
export async function getCacheGeneration(key: string): Promise<string | null> {
  return redisFailOpen(async (redis) => (await redis.get(key)) ?? "0", null);
}

import { ensureRedis } from "@/lib/redis";

// The Redis client retries a dead connection forever, so without a bound a
// Redis outage would hang sign-in instead of failing open.
const REDIS_TIMEOUT_MS = 500;

export function getClientIp(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

async function increment(key: string, windowSeconds: number) {
  const redis = await ensureRedis();
  const redisKey = `ratelimit:${key}`;
  const [count, ttl] = await redis.multi().incr(redisKey).ttl(redisKey).exec();

  // Re-arming any key left without a TTL means a failed EXPIRE can never
  // turn into a permanent lockout.
  if (Number(ttl) === -1) {
    await redis.expire(redisKey, windowSeconds);
    return { count: Number(count), ttl: windowSeconds };
  }

  return { count: Number(count), ttl: Number(ttl) };
}

async function failOpen<T>(work: Promise<T>, fallback: T) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), REDIS_TIMEOUT_MS);
  });

  try {
    // Fail open: a Redis outage must not lock every user out of sign-in.
    return await Promise.race([work.catch(() => fallback), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function isRateLimited(key: string, limit: number, windowSeconds: number) {
  return failOpen(increment(key, windowSeconds).then(({ count }) => count > limit), false);
}

export async function rateLimitRetryAfter(key: string, limit: number, windowSeconds: number) {
  return failOpen<number | null>(
    increment(key, windowSeconds).then(({ count, ttl }) => (count > limit ? Math.max(ttl, 1) : null)),
    null
  );
}

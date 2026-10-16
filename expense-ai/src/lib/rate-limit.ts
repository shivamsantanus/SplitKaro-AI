import { ensureRedis } from "@/lib/redis";

// The Redis client retries a dead connection forever, so without a bound a
// Redis outage would hang sign-in instead of failing open.
const REDIS_TIMEOUT_MS = 500;

export function getClientIp(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

async function incrementAndCheck(key: string, limit: number, windowSeconds: number) {
  const redis = await ensureRedis();
  const redisKey = `ratelimit:${key}`;
  const [count, ttl] = await redis.multi().incr(redisKey).ttl(redisKey).exec();

  // Re-arming any key left without a TTL means a failed EXPIRE can never
  // turn into a permanent lockout.
  if (Number(ttl) === -1) await redis.expire(redisKey, windowSeconds);

  return Number(count) > limit;
}

export async function isRateLimited(key: string, limit: number, windowSeconds: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), REDIS_TIMEOUT_MS);
  });

  try {
    // Fail open: a Redis outage must not lock every user out of sign-in.
    return await Promise.race([incrementAndCheck(key, limit, windowSeconds).catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

import { redisFailOpen } from "@/lib/redis";

const AI_PARSE_PER_MINUTE = 20;
const AI_PARSE_PER_DAY = 300;

export function getClientIp(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

// Fails open (null): a Redis outage must not lock every user out of sign-in.
function increment(key: string, windowSeconds: number) {
  return redisFailOpen<{ count: number; ttl: number } | null>(async (redis) => {
    const redisKey = `ratelimit:${key}`;
    const [count, ttl] = await redis.multi().incr(redisKey).ttl(redisKey).exec();

    // Re-arming any key left without a TTL means a failed EXPIRE can never
    // turn into a permanent lockout.
    if (Number(ttl) === -1) {
      await redis.expire(redisKey, windowSeconds);
      return { count: Number(count), ttl: windowSeconds };
    }

    return { count: Number(count), ttl: Number(ttl) };
  }, null);
}

export async function isRateLimited(key: string, limit: number, windowSeconds: number) {
  const counter = await increment(key, windowSeconds);
  return counter !== null && counter.count > limit;
}

export async function rateLimitRetryAfter(key: string, limit: number, windowSeconds: number) {
  const counter = await increment(key, windowSeconds);
  return counter !== null && counter.count > limit ? Math.max(counter.ttl, 1) : null;
}

export type AiParseQuotaRejection = {
  message: string;
  code: "rate_limited" | "daily_limit";
  retryAfter: number;
};

// One budget per user shared by web, mobile and the bots, keyed by user id so no email lands in
// a Redis key. Fails open when Redis is down; Gemini's own quota is the backstop.
export async function consumeAiParseQuota(userId: string): Promise<AiParseQuotaRejection | null> {
  if (await isRateLimited(`ai-parse:${userId}`, AI_PARSE_PER_MINUTE, 60)) {
    return { message: "Too many requests. Please wait a minute and try again.", code: "rate_limited", retryAfter: 60 };
  }

  // Checked only after the minute bucket passes, so rejected retries never burn the daily budget.
  const dayRetryAfter = await rateLimitRetryAfter(`ai-parse-day:${userId}`, AI_PARSE_PER_DAY, 86400);
  if (dayRetryAfter !== null) {
    return { message: "Daily limit reached. Please try again later.", code: "daily_limit", retryAfter: dayRetryAfter };
  }

  return null;
}

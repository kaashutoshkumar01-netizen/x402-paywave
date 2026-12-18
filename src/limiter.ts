// One rate-limiter interface for the whole server: Redis when REDIS_URL is set (shared across instances), memory otherwise.
// If Redis fails, we fail OPEN for ordinary routes only when FAIL_OPEN is not "off", and log it. Login limits fail CLOSED.
import { RateLimiter } from "./ratelimit.ts";
import { Redis, RedisLimiter } from "./redis.ts";

export type AsyncLimiter = { allow(key: string, nowMs?: number): Promise<boolean> };

export function makeLimiters(redisUrl: string | undefined) {
  const redis = redisUrl ? new Redis(redisUrl) : null;
  function make(name: string, max: number, windowMs: number, failClosed = false): AsyncLimiter {
    const mem = new RateLimiter(max, windowMs);
    if (!redis) return { allow: async (k, now = Date.now()) => mem.allow(k, now) };
    const rl = new RedisLimiter(redis, name, max, windowMs);
    return {
      allow: async (k, now = Date.now()) => {
        try { return await rl.allow(k); }
        catch (e) { console.error(`[redis] limiter ${name}: ${(e as Error).message}`); return failClosed ? false : mem.allow(k, now); }
      },
    };
  }
  return { make, redis };
}

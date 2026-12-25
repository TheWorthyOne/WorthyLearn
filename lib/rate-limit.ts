type RateLimitOptions = {
  maxRequests: number;
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
};

const buckets = new Map<string, number[]>();

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getRateLimitConfig(route: "generate" | "lesson"): RateLimitOptions {
  const windowMs = parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
  const maxRequests = route === "generate"
    ? parsePositiveInt(process.env.RATE_LIMIT_GENERATE_MAX, 10)
    : parsePositiveInt(process.env.RATE_LIMIT_LESSON_MAX, 20);
  return { maxRequests, windowMs };
}

export function checkRateLimit(
  route: "generate" | "lesson",
  userId: string,
  options: RateLimitOptions = getRateLimitConfig(route),
  now: number = Date.now(),
): RateLimitResult {
  const key = `${route}:${userId}`;
  const cutoff = now - options.windowMs;
  const existing = buckets.get(key) ?? [];
  const active = existing.filter((timestamp) => timestamp > cutoff);

  if (active.length >= options.maxRequests) {
    buckets.set(key, active);
    const oldest = active[0] ?? now;
    const retryAfterMs = Math.max(1_000, oldest + options.windowMs - now);
    return {
      allowed: false,
      limit: options.maxRequests,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
    };
  }

  active.push(now);
  buckets.set(key, active);

  // Opportunistic pruning when map grows large
  if (buckets.size > 1_000) {
    for (const [entryKey, timestamps] of buckets.entries()) {
      const stillActive = timestamps.filter((timestamp) => timestamp > cutoff);
      if (stillActive.length === 0) {
        buckets.delete(entryKey);
      } else {
        buckets.set(entryKey, stillActive);
      }
    }
  }

  return {
    allowed: true,
    limit: options.maxRequests,
    remaining: Math.max(0, options.maxRequests - active.length),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimits() {
  buckets.clear();
}

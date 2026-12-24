export type RateLimiter = {
  limit(options: {
    key: string;
  }): Promise<{ success: boolean; retryAfter: number }>;
};

const MAX_TRACKED_KEYS = 10_000;

/**
 * Fixed-window limiter in process memory. Budgets are per instance, which is
 * enough while v2 runs as one container. `retryAfter` is in seconds.
 */
export function createMemoryRateLimiter(
  { limit, periodSeconds }: { limit: number; periodSeconds: number },
  now: () => number = Date.now,
): RateLimiter {
  const period = periodSeconds * 1000;
  // Oldest window first: a key moves to the end when its window restarts.
  const windows = new Map<string, { start: number; count: number }>();
  return {
    async limit({ key }) {
      const time = now();
      let window = windows.get(key);
      if (!window || time - window.start >= period) {
        windows.delete(key);
        for (const [oldest, { start }] of windows) {
          if (time - start < period && windows.size < MAX_TRACKED_KEYS) break;
          windows.delete(oldest);
        }
        window = { start: time, count: 0 };
        windows.set(key, window);
      }
      window.count += 1;
      return {
        success: window.count <= limit,
        retryAfter: Math.ceil((window.start + period - time) / 1000),
      };
    },
  };
}

/**
 * Requests per minute. A whole campus can share one IP address, so the strict
 * budgets are per user, and the ones per address only stop floods.
 */
const BUDGETS = {
  userReads: 120,
  userWrites: 30,
  addressReads: 6000,
  addressWrites: 1000,
  failedSignIns: 100,
};

export type RateLimits = Record<keyof typeof BUDGETS, RateLimiter>;

export function createRateLimits(budgets: Partial<typeof BUDGETS> = {}) {
  return Object.fromEntries(
    Object.entries({ ...BUDGETS, ...budgets }).map(([name, limit]) => [
      name,
      createMemoryRateLimiter({ limit, periodSeconds: 60 }),
    ]),
  ) as RateLimits;
}

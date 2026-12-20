export type RateLimiter = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};

const MAX_TRACKED_KEYS = 10_000;

/**
 * Fixed-window limiter in process memory. Budgets are per instance, which is
 * enough while v2 runs as one container; #32 adds per-route budgets.
 */
export function createMemoryRateLimiter(
  { limit, periodSeconds }: { limit: number; periodSeconds: number },
  now: () => number = Date.now,
): RateLimiter {
  const period = periodSeconds * 1000;
  const windows = new Map<string, { start: number; count: number }>();
  return {
    async limit({ key }) {
      const time = now();
      const current = windows.get(key);
      if (current && time - current.start < period) {
        current.count += 1;
        return { success: current.count <= limit };
      }
      if (windows.size >= MAX_TRACKED_KEYS) {
        for (const [stale, window] of windows) {
          if (time - window.start >= period) windows.delete(stale);
        }
      }
      if (windows.size >= MAX_TRACKED_KEYS) {
        // Every tracked key is still inside its window; drop the oldest.
        const oldest = windows.keys().next().value;
        if (oldest !== undefined) windows.delete(oldest);
      }
      windows.set(key, { start: time, count: 1 });
      return { success: true };
    },
  };
}

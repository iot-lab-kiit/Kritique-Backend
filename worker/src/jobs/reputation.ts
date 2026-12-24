import { setTimeout as sleep } from "node:timers/promises";
import type { Db } from "../db/client";
import { recomputeKarma } from "../lib/reputation";

const DAY_MS = 86_400_000;

/**
 * Recomputes all karma at start and then daily. Writes already keep it right,
 * so `corrected` above 0 means imported votes, new rules, or a bug.
 */
export async function runReputation(db: Db) {
  for (;;) {
    try {
      const corrected = await recomputeKarma(db);
      console.log(
        JSON.stringify({ level: "info", event: "karma_recomputed", corrected }),
      );
    } catch (error) {
      console.log(
        JSON.stringify({
          level: "error",
          event: "karma_failed",
          error: String(error),
        }),
      );
    }
    await sleep(DAY_MS);
  }
}

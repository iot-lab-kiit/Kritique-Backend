import { setTimeout as sleep } from "node:timers/promises";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { faculty, reviews, votes } from "../db/schema";

const EVERY_MS = 15 * 60_000;

/** After this many days, a review or vote counts half as much. */
const HALF_LIFE_DAYS = 7;
/** What a vote counts for, compared with a review. */
const VOTE_WEIGHT = 0.2;

// Points double every half-life counted from a fixed date, instead of halving
// as they age. The order is the same, but a score only changes when there is
// new activity, so pages of a list still fit together after a recomputation.
// The numbers fit in a double until 2049.
const START = Date.parse("2030-01-01T00:00:00Z");
const points = (time: string) =>
  2 ** ((Date.parse(time) - START) / (HALF_LIFE_DAYS * 86_400_000));

/** Recomputes every trending score and returns how many changed. */
export async function recomputeTrending(db: Db) {
  const [teachers, activity] = await db.batch([
    db.select({ id: faculty.id, score: faculty.trendingScore }).from(faculty),
    // Someone who votes on many reviews of one teacher counts once, with their
    // latest vote. Computed here because libSQL has no `pow`.
    db
      .select({
        facultyId: reviews.facultyId,
        time: reviews.createdAt,
        weight: sql<number>`1`,
      })
      .from(reviews)
      .where(eq(reviews.status, "published"))
      .unionAll(
        db
          .select({
            facultyId: reviews.facultyId,
            time: sql<string>`max(${votes.createdAt})`,
            weight: sql<number>`${VOTE_WEIGHT}`,
          })
          .from(votes)
          .innerJoin(reviews, eq(reviews.id, votes.reviewId))
          .where(eq(reviews.status, "published"))
          .groupBy(reviews.facultyId, votes.userId),
      ),
  ]);
  const scores = new Map<string, number>();
  for (const { facultyId, time, weight } of activity) {
    scores.set(facultyId, (scores.get(facultyId) ?? 0) + weight * points(time));
  }

  const updates = teachers.flatMap(({ id, score }) => {
    const trendingScore = scores.get(id) ?? 0;
    // Adding the same numbers in another order can differ in the last digits.
    return Math.abs(trendingScore - score) <= 1e-9 * trendingScore
      ? []
      : [db.update(faculty).set({ trendingScore }).where(eq(faculty.id, id))];
  });
  const [first, ...rest] = updates;
  if (first) await db.batch([first, ...rest]);
  return updates.length;
}

/** Keeps trending scores up to date, for as long as the process runs. */
export async function runTrending(db: Db) {
  for (;;) {
    try {
      await recomputeTrending(db);
    } catch (error) {
      console.log(
        JSON.stringify({
          level: "error",
          event: "trending_failed",
          error: String(error),
        }),
      );
    }
    await sleep(EVERY_MS);
  }
}

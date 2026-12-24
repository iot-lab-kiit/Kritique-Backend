import { setTimeout as sleep } from "node:timers/promises";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { moderationJobs, replies, reviews } from "../db/schema";
import type { Moderator, Verdict } from "../lib/moderation";
import { refreshKarma } from "../lib/reputation";
import { refreshReplyCount } from "../routes/replies";
import { refreshFacultyStats } from "../routes/reviews";

const POLL_MS = 5_000;

/** 1 minute, doubling up to 1 hour. Never gives up. */
const retryDelayMs = (attempts: number) =>
  Math.min(60_000 * 2 ** attempts, 3_600_000);

const log = (level: string, event: string, fields: object) =>
  console.log(JSON.stringify({ level, event, ...fields }));

/**
 * Checks the next due review or reply; false when none is due. Flagged content
 * is hidden for a moderator (#64). When the check fails, the content stays
 * published and is tried again later.
 */
// ponytail: jobs aren't claimed, so two servers on one database would check the
// same text twice (harmless). Claim them if that ever wastes real time.
export async function moderateNext(
  db: Db,
  moderator: Moderator,
  now = new Date(),
): Promise<boolean> {
  const [row] = await db
    .select({ job: moderationJobs, review: reviews, reply: replies })
    .from(moderationJobs)
    .leftJoin(reviews, eq(reviews.id, moderationJobs.reviewId))
    .leftJoin(replies, eq(replies.id, moderationJobs.replyId))
    .where(
      and(
        eq(moderationJobs.status, "queued"),
        lte(moderationJobs.runAt, now.toISOString()),
      ),
    )
    .orderBy(asc(moderationJobs.runAt))
    .limit(1);
  if (!row) return false;
  const { job, review, reply } = row;
  const isJob = eq(moderationJobs.id, job.id);

  let verdict: Verdict;
  try {
    verdict = await moderator(review?.feedback ?? reply?.text ?? "");
  } catch (error) {
    const runAt = new Date(now.getTime() + retryDelayMs(job.attempts));
    await db
      .update(moderationJobs)
      .set({ attempts: job.attempts + 1, runAt: runAt.toISOString() })
      .where(isJob);
    log("error", "moderation_failed", {
      jobId: job.id,
      attempts: job.attempts + 1,
      error: String(error),
    });
    return true;
  }

  const finish = db
    .update(moderationJobs)
    .set({
      status: verdict.decision === "flag" ? "flagged" : "allowed",
      category: verdict.category,
      attempts: job.attempts + 1,
      updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    })
    .where(isJob);
  // The job's id is gone if the text was edited or deleted during the check.
  const stillCurrent = sql`exists (select 1 from ${moderationJobs} where ${isJob})`;

  if (verdict.decision === "allow") {
    await finish;
  } else if (review) {
    await db.batch([
      db
        .update(reviews)
        .set({ status: "hidden" })
        .where(
          and(
            eq(reviews.id, review.id),
            eq(reviews.status, "published"),
            stillCurrent,
          ),
        ),
      refreshFacultyStats(db, review.universityId, review.facultyId),
      refreshKarma(db, review.userId),
      finish,
    ]);
  } else if (reply) {
    await db.batch([
      db
        .update(replies)
        .set({ status: "hidden" })
        .where(
          and(
            eq(replies.id, reply.id),
            eq(replies.status, "published"),
            stillCurrent,
          ),
        ),
      refreshReplyCount(db, reply.reviewId),
      finish,
    ]);
  }
  return true;
}

/**
 * Checks queued content one at a time, for as long as the process runs. `idle`
 * is other AI work, done one piece at a time when nothing waits for a check.
 */
export async function runModeration(
  db: Db,
  moderator: Moderator,
  idle: () => Promise<boolean> = async () => false,
) {
  for (;;) {
    let checked = false;
    try {
      checked = (await moderateNext(db, moderator)) || (await idle());
    } catch (error) {
      log("error", "moderation_loop_failed", { error: String(error) });
    }
    if (!checked) await sleep(POLL_MS);
  }
}

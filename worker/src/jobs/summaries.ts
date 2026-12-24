import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { facultySummaries } from "../db/schema";
import type { Moderator } from "../lib/moderation";
import { AI_MODEL } from "../lib/ollama";
import {
  MIN_REVIEWS,
  NEW_REVIEWS,
  SUMMARY_PARTS,
  type Summarizer,
  WRITTEN_REVIEW,
} from "../lib/summary";

const CHECK_EVERY_MS = 60_000;
const RETRY_MS = 3_600_000;

// Written reviews that have passed the AI check, or never needed it.
const settled = sql`${WRITTEN_REVIEW} and not exists (
  select 1 from moderation_jobs j
  where j.review_id = r.id and j.status = 'queued')`;

const log = (level: string, event: string, fields: object) =>
  console.log(JSON.stringify({ level, event, ...fields }));

/**
 * Returns a function that writes at most one summary per call: a faculty
 * member's first, or a new one after NEW_REVIEWS new reviews. It returns false
 * when none is due. Edits and deletions don't count.
 */
export function createSummaryJob(
  db: Db,
  summarize: Summarizer,
  moderator: Moderator,
) {
  // ponytail: in memory, so a restart retries failures at once.
  const retryAt = new Map<string, number>();
  let nextCheck = 0;

  return async (now = Date.now()): Promise<boolean> => {
    if (now < nextCheck) return false;
    const due = await db.all<{ id: string; universityId: string }>(sql`
      select f.id, f.university_id as universityId
      from faculty f left join faculty_summaries s on s.faculty_id = f.id
      where (select count(*) from reviews r
          where r.faculty_id = f.id and ${settled}) >= ${MIN_REVIEWS}
        and (s.faculty_id is null or (select count(*) from reviews r
          where r.faculty_id = f.id and ${settled} and r.id not in
            (select value from json_each(s.review_ids))) >= ${NEW_REVIEWS})`);
    const next = due.find(({ id }) => (retryAt.get(id) ?? 0) <= now);
    if (!next) {
      nextCheck = now + CHECK_EVERY_MS;
      return false;
    }

    try {
      const rows = await db.all<{ id: string; text: string }>(sql`
        select r.id, coalesce(r.masked_feedback, r.feedback) as text
        from reviews r where r.faculty_id = ${next.id} and ${settled}
        order by r.created_at desc, r.id desc`);
      const summary = await summarize(rows.map((row) => row.text));
      const text = SUMMARY_PARTS.flatMap((part) => summary[part] ?? []);
      const flagged =
        text.length > 0 &&
        (await moderator(text.join(" "))).decision === "flag";
      const values = {
        ...summary,
        status: flagged ? ("hidden" as const) : ("published" as const),
        model: AI_MODEL,
        reviewIds: rows.map((row) => row.id),
        createdAt: new Date(now).toISOString(),
      };
      await db
        .insert(facultySummaries)
        .values({
          facultyId: next.id,
          universityId: next.universityId,
          ...values,
        })
        .onConflictDoUpdate({
          target: facultySummaries.facultyId,
          set: values,
        });
      retryAt.delete(next.id);
    } catch (error) {
      retryAt.set(next.id, now + RETRY_MS);
      log("error", "summary_failed", {
        facultyId: next.id,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
    return true;
  };
}

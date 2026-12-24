import { sql } from "drizzle-orm";
import type { Db } from "../db/client";

// Each function queues a push for src/jobs/notify.ts. Run it in the same batch
// as the write. Only people with a registered phone get a row, never the
// person who acted. A row that is already waiting is kept.

const runIn = (interval: string) =>
  sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ${interval})`;

/** Tells the review's author about a reply. Run it after the insert. */
export const enqueueReplyNotification = (db: Db, replyId: string) =>
  // The minute groups quick replies and gives the AI check time to finish.
  db.run(sql`
    insert into notification_jobs (user_id, type, target_id, created_at, run_at)
    select r.user_id, 'reply', r.id, p.created_at, ${runIn("+1 minute")}
    from replies p join reviews r on r.id = p.review_id
    where p.id = ${replyId} and r.user_id <> p.user_id
      and exists (select 1 from devices d where d.user_id = r.user_id)
    on conflict do nothing`);

/**
 * Tells the review's author about upvotes, at most hourly. Run it before the
 * vote is written, so that repeating the same vote doesn't count.
 */
export const enqueueUpvoteNotification = (
  db: Db,
  reviewId: string,
  voterId: string,
  value: 1 | -1,
) =>
  db.run(sql`
    insert into notification_jobs (user_id, type, target_id, run_at)
    select r.user_id, 'upvote', r.id, ${runIn("+1 hour")}
    from reviews r
    where ${value} = 1 and r.id = ${reviewId} and r.user_id <> ${voterId}
      and exists (select 1 from devices d where d.user_id = r.user_id)
      and not exists (select 1 from votes v
        where v.review_id = r.id and v.user_id = ${voterId} and v.value = 1)
    on conflict do nothing`);

/**
 * Tells everyone who saved the teacher about a new review, at most hourly. Run
 * it after the insert. Does nothing if the review wasn't created.
 */
export const enqueueBookmarkNotifications = (db: Db, reviewId: string) =>
  db.run(sql`
    insert into notification_jobs (user_id, type, target_id, created_at, run_at)
    select b.user_id, 'bookmark', r.faculty_id, r.created_at, ${runIn("+1 hour")}
    from reviews r join bookmarks b on b.faculty_id = r.faculty_id
    where r.id = ${reviewId} and b.user_id <> r.user_id
      and exists (select 1 from devices d where d.user_id = b.user_id)
    on conflict do nothing`);

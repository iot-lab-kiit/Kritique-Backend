import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  devices,
  faculty,
  notificationJobs,
  reviews,
  users,
} from "../db/schema";
import type { Push, PushSender } from "../lib/fcm";

const POLL_MS = 5_000;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long a reply's push waits for the AI check. */
const CHECK_WAIT_MS = 10 * MINUTE_MS;

type Job = typeof notificationJobs.$inferSelect;

/** 1 minute, doubling up to 1 hour. `dropStale` ends it after a day. */
const retryDelayMs = (attempts: number) =>
  Math.min(MINUTE_MS * 2 ** attempts, 60 * MINUTE_MS);

const ago = (now: Date, ms: number) =>
  new Date(now.getTime() - ms).toISOString();

const log = (level: string, event: string, fields: object) =>
  console.log(JSON.stringify({ level, event, ...fields }));

// Takes the next due job out of the queue, so a crash can lose a push but
// never repeat one.
async function claim(db: Db, now: Date, moderated: boolean) {
  const waitsForCheck = moderated
    ? sql`and not (n.type = 'reply' and n.created_at > ${ago(now, CHECK_WAIT_MS)}
        and exists (select 1 from replies p
          join moderation_jobs m on m.reply_id = p.id and m.status = 'queued'
          where p.review_id = n.target_id and p.created_at >= n.created_at))`
    : sql``;
  const [job] = await db
    .delete(notificationJobs)
    .where(
      sql`(user_id, type, target_id) = (
        select n.user_id, n.type, n.target_id from notification_jobs n
        where n.run_at <= ${now.toISOString()} ${waitsForCheck}
        order by n.run_at limit 1)`,
    )
    .returning();
  return job as Job | undefined;
}

/**
 * The push for a job as things stand now, or null when there is nothing left
 * to tell: the content was removed, hidden or written by someone the recipient
 * blocked, or they turned this type off.
 */
// A student's review is anonymous, so its pushes don't say who it is about:
// others can read a lock screen. They don't quote replies either.
async function compose(db: Db, job: Job): Promise<Push | null> {
  const { userId, type, targetId, createdAt } = job;
  const tag = `${type}:${targetId}`;
  const fromOthers = (author: string) =>
    sql`${sql.raw(author)} <> ${userId} and ${sql.raw(author)} not in
      (select blocked_user_id from blocks where user_id = ${userId})`;

  if (type === "bookmark") {
    const [row] = await db
      .select({
        name: faculty.name,
        count: sql<number>`(select count(*) from reviews r
          where r.faculty_id = ${targetId} and r.status = 'published'
          and r.created_at >= ${createdAt} and ${fromOthers("r.user_id")})`,
      })
      .from(faculty)
      .innerJoin(users, eq(users.id, userId))
      .where(
        and(
          eq(faculty.id, targetId),
          eq(users.notifyBookmarks, true),
          sql`exists (select 1 from bookmarks b
            where b.user_id = ${userId} and b.faculty_id = ${targetId})`,
        ),
      );
    if (!row?.count) return null;
    return {
      title: row.name,
      body: row.count === 1 ? "1 new review" : `${row.count} new reviews`,
      channel: "bookmarks",
      tag,
      data: { type, facultyId: targetId },
    };
  }

  const isReply = type === "reply";
  const [row] = await db
    .select({
      facultyId: reviews.facultyId,
      upvotes: reviews.upvotes,
      count: isReply
        ? sql<number>`(select count(*) from replies p
            where p.review_id = ${targetId} and p.status = 'published'
            and p.created_at >= ${createdAt} and ${fromOthers("p.user_id")})`
        : sql<number>`(select count(*) from votes v
            where v.review_id = ${targetId} and v.value = 1
            and v.updated_at >= ${createdAt} and ${fromOthers("v.user_id")})`,
    })
    .from(reviews)
    .innerJoin(users, eq(users.id, reviews.userId))
    .where(
      and(
        eq(reviews.id, targetId),
        eq(reviews.userId, userId),
        eq(reviews.status, "published"),
        eq(isReply ? users.notifyReplies : users.notifyUpvotes, true),
      ),
    );
  if (!row?.count) return null;
  const data = { type, reviewId: targetId, facultyId: row.facultyId };
  if (isReply) {
    return {
      title: row.count === 1 ? "New reply" : "New replies",
      body:
        row.count === 1
          ? "Someone replied to your review."
          : `Your review has ${row.count} new replies.`,
      channel: "replies",
      tag,
      data,
    };
  }
  return {
    title: "Your review is helping others",
    body: `It now has ${row.upvotes} ${row.upvotes === 1 ? "upvote" : "upvotes"}.`,
    channel: "upvotes",
    tag,
    data,
  };
}

/**
 * Sends the next due notification to every phone of its recipient; false when
 * none is due. Deletes tokens that no longer work. `moderated` holds back
 * replies until the AI check has seen them.
 */
export async function notifyNext(
  db: Db,
  send: PushSender,
  { now = new Date(), moderated = false } = {},
): Promise<boolean> {
  const job = await claim(db, now, moderated);
  if (!job) return false;

  try {
    const push = await compose(db, job);
    if (!push) return true;
    const phones = await db
      .select({ token: devices.token })
      .from(devices)
      .where(eq(devices.userId, job.userId));
    const results = await Promise.allSettled(
      phones.map(({ token }) => send(token, push)),
    );

    const dead = phones.filter((_, i) => {
      const result = results[i];
      return result.status === "fulfilled" && !result.value;
    });
    if (dead.length > 0) {
      await db.delete(devices).where(
        and(
          eq(devices.userId, job.userId),
          inArray(
            devices.token,
            dead.map(({ token }) => token),
          ),
        ),
      );
    }
    // Once a phone has it, trying again would only repeat it there.
    const delivered = results.some((r) => r.status === "fulfilled" && r.value);
    const failure = results.find((r) => r.status === "rejected");
    if (failure && !delivered) throw failure.reason;
  } catch (error) {
    const attempts = job.attempts + 1;
    const runAt = ago(now, -retryDelayMs(job.attempts));
    const retry = { attempts, runAt, createdAt: job.createdAt };
    // New activity may have queued the same notification meanwhile.
    await db
      .insert(notificationJobs)
      .values({ ...job, ...retry })
      .onConflictDoUpdate({
        target: [
          notificationJobs.userId,
          notificationJobs.type,
          notificationJobs.targetId,
        ],
        set: retry,
      });
    log("error", "notification_failed", {
      type: job.type,
      attempts,
      error: String(error),
    });
  }
  return true;
}

/** Drops notifications that couldn't be sent within a day. */
export const dropStale = (db: Db, now = new Date()) =>
  db
    .delete(notificationJobs)
    .where(lt(notificationJobs.createdAt, ago(now, DAY_MS)));

/**
 * Sends queued notifications for as long as the process runs. Without `send`
 * it only drops old ones, so they don't pile up.
 */
export async function runNotifications(
  db: Db,
  send: PushSender | undefined,
  options: { moderated: boolean },
) {
  for (;;) {
    let sent = false;
    try {
      await dropStale(db);
      if (send) sent = await notifyNext(db, send, options);
    } catch (error) {
      log("error", "notification_loop_failed", { error: String(error) });
    }
    if (!sent) await sleep(POLL_MS);
  }
}

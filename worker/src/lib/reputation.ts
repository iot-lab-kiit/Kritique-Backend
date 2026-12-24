import { inArray, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { users } from "../db/schema";

/** What each badge counts, and the count needed for levels 1, 2 and 3. */
const BADGES = [
  { type: "reviewer", levels: [3, 10, 25] },
  { type: "helpful", levels: [5, 25, 100] },
  { type: "supporter", levels: [5, 20, 50] },
  { type: "pioneer", levels: [1, 5, 10] },
  { type: "detailed", levels: [3, 10, 25] },
  { type: "regular", levels: [3, 6, 12] },
  { type: "favourite", levels: [5, 15, 40] },
  { type: "conversation", levels: [5, 20, 50] },
  { type: "guide", levels: [3, 10, 25] },
] as const;

/** Characters that make a review count as detailed. */
const DETAILED_LENGTH = 150;

type BadgeCounts = Record<(typeof BADGES)[number]["type"], number>;
const NO_COUNTS = Object.fromEntries(
  BADGES.map(({ type }) => [type, 0]),
) as BadgeCounts;

export type AuthorRow = { anonName: string } & BadgeCounts;

// The blank authors that account deletion leaves behind don't earn badges.
const isPerson = sql`users.firebase_uid not like 'deleted:%'`;
const personCount = (query: SQL) =>
  sql<number>`case when ${isPerson} then (${query}) else 0 end`;

// Only karma is stored. The rest is counted when read, over one student's own
// few rows.
const authorColumns = {
  anonName: users.anonName,
  /** Published reviews. */
  reviewer: personCount(sql`select count(*) from reviews br
    where br.user_id = users.id and br.status = 'published'`),
  /** Karma. */
  helpful: users.karma,
  /** Other students' reviews they replied to, each counted once. */
  supporter: personCount(sql`select count(distinct bp.review_id)
    from replies bp join reviews br on br.id = bp.review_id
    where bp.user_id = users.id and bp.status = 'published'
      and br.status = 'published' and br.user_id <> users.id`),
  /** Teachers whose first published review is theirs. */
  pioneer: personCount(sql`select count(*) from reviews br
    where br.user_id = users.id and br.status = 'published'
      and not exists (select 1 from reviews be
        where be.faculty_id = br.faculty_id and be.status = 'published'
          and (be.created_at, be.id) < (br.created_at, br.id))`),
  /** Published reviews with a long text. */
  detailed: personCount(sql`select count(*) from reviews br
    where br.user_id = users.id and br.status = 'published'
      and length(trim(br.feedback)) >= ${DETAILED_LENGTH}`),
  /** Months (UTC) in which they wrote a review that is published. */
  regular: personCount(sql`select count(distinct substr(br.created_at, 1, 7))
    from reviews br where br.user_id = users.id and br.status = 'published'`),
  /** Upvotes minus downvotes on their best review. */
  favourite: personCount(sql`
    select max(0, coalesce(max(br.upvotes - br.downvotes), 0))
    from reviews br where br.user_id = users.id and br.status = 'published'`),
  /** Different students who replied to their reviews. */
  conversation: personCount(sql`select count(distinct bp.user_id)
    from reviews br join replies bp on bp.review_id = br.id
    where br.user_id = users.id and br.status = 'published'
      and bp.status = 'published' and bp.user_id <> users.id`),
  /** Published reviews that name the course. */
  guide: personCount(sql`select count(*) from reviews br
    where br.user_id = users.id and br.status = 'published'
      and br.course is not null`),
};

/**
 * Reads the authors of one page. A separate query, because inside the page's
 * own query SQLite would count for every row before sorting.
 */
export async function readAuthors(db: Db, userIds: string[]) {
  const rows = await db
    .select({ id: users.id, author: authorColumns })
    .from(users)
    .where(inArray(users.id, [...new Set(userIds)]));
  const authors = new Map(rows.map(({ id, author }) => [id, author]));
  return (userId: string): AuthorRow =>
    // Missing only if the account was deleted since the page was read.
    authors.get(userId) ?? {
      anonName: "Deleted student",
      ...NO_COUNTS,
    };
}

/** Reads one author. Run it after a write, so the counts include it. */
export const readAuthor = async (db: Db, userId: string) =>
  (await readAuthors(db, [userId]))(userId);

/** Every badge with its level (0 is not earned) and the count for the next. */
export const badgeProgress = (counts: BadgeCounts) =>
  BADGES.map(({ type, levels }) => {
    const count = counts[type];
    return {
      type,
      level: levels.filter((needed) => count >= needed).length,
      count,
      next: levels.find((needed) => count < needed) ?? null,
    };
  });

/**
 * An author as others see them: earned badges without the counts, highest level
 * first, so an app can show just the first few.
 */
export const toAuthor = (id: string, author: AuthorRow) => ({
  id,
  anonName: author.anonName,
  badges: badgeProgress(author)
    .filter(({ level }) => level > 0)
    .sort((a, b) => b.level - a.level)
    .map(({ type, level }) => ({ type, level })),
});

/** Most that one voter, and all voters together, move an author in a day. */
const VOTER_DAILY_CAP = 1;
const DAILY_CAP = 10;

const clamp = (value: SQL, cap: number) =>
  sql`max(${sql.raw(String(-cap))}, min(${sql.raw(String(cap))}, ${value}))`;

/**
 * Karma of the row in `users` that is being updated: upvotes minus downvotes
 * on their published reviews, capped per UTC day and never below 0.
 */
const karma = (withoutVoter?: string) => sql`(
  select max(0, coalesce(sum(per_day.points), 0)) from (
    select ${clamp(sql`sum(per_voter.points)`, DAILY_CAP)} as points from (
      select substr(v.created_at, 1, 10) as day,
        ${clamp(sql`sum(v.value)`, VOTER_DAILY_CAP)} as points
      from reviews r join votes v on v.review_id = r.id
      where r.user_id = users.id and r.status = 'published'
        ${withoutVoter ? sql`and v.user_id <> ${withoutVoter}` : sql``}
      group by day, v.user_id
    ) per_voter group by per_voter.day
  ) per_day)`;

/**
 * Recomputes one author's karma. Run it in the same batch as any write that
 * changes votes on their reviews or which of those are published, after it.
 */
export const refreshKarma = (db: Db, authorId: string) =>
  db.run(sql`update users set karma = ${karma()}
    where id = ${authorId} and ${isPerson}`);

/** Takes a voter's votes out of every author's karma. Run it before deleting them. */
export const removeVoterFromKarma = (db: Db, voterId: string) =>
  db.run(sql`update users set karma = ${karma(voterId)}
    where ${isPerson} and id in (select r.user_id from reviews r
      join votes v on v.review_id = r.id where v.user_id = ${voterId})`);

/** Recomputes everyone and returns how many were wrong. */
export async function recomputeKarma(db: Db) {
  const result = await db.run(sql`update users set karma = ${karma()}
    where ${isPerson} and karma <> ${karma()}`);
  return result.rowsAffected;
}

import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { reviews, users, votes } from "../db/schema";
import { scoped } from "../db/scope";
import {
  decodeCursor,
  invalidCursor,
  pageQuery,
  toPage,
} from "../lib/pagination";
import type { TenantEnv } from "../middleware/tenant";
import { validate } from "../middleware/validate";

type ReviewRow = typeof reviews.$inferSelect;

// Others see the masked text; the author sees what they wrote.
export function toReview(
  row: ReviewRow,
  anonName: string,
  viewerId: string | null,
  myVote: number | null,
) {
  const isMine = row.userId === viewerId;
  const feedback = isMine ? row.feedback : (row.maskedFeedback ?? row.feedback);
  const criteria = Object.fromEntries(
    Object.entries({
      teaching: row.teaching,
      grading: row.grading,
      attendance: row.attendance,
      approachability: row.approachability,
    }).filter(([, value]) => value !== null),
  );
  return {
    id: row.id,
    facultyId: row.facultyId,
    author: { id: row.userId, anonName },
    rating: row.rating,
    ...(feedback && { feedback }),
    ...(Object.keys(criteria).length > 0 && { criteria }),
    ...(row.course && { course: row.course }),
    ...(row.semester && { semester: row.semester }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    status: row.status,
    isMine,
    replyCount: row.replyCount,
    upvotes: row.upvotes,
    downvotes: row.downvotes,
    myVote: myVote ?? 0,
  };
}

export const reviewListQuery = z.strictObject({
  ...pageQuery,
  sort: z.enum(["newest", "helpful"]).optional(),
});
const newestKey = z.tuple([z.string(), z.string()]);
const helpfulKey = z.tuple([z.number().int(), z.string(), z.string()]);
const net = sql<number>`(${reviews.upvotes} - ${reviews.downvotes})`;

// One page of reviews in the caller's university, newest first or by net
// votes. Returns null for a cursor that doesn't belong to this list.
// ponytail: helpful order pages over live vote counts, so a review whose
// score changes between fetches can repeat or be skipped; snapshot scores if
// that becomes visible.
export async function reviewPage(
  c: Context<TenantEnv>,
  options: {
    tag: string;
    where: SQL | undefined;
    sort?: "newest" | "helpful";
    limit?: number;
    cursor?: string;
  },
) {
  const { sort = "newest", limit = 20, cursor } = options;
  const tag = `${options.tag}:${sort}`;
  let after: SQL | undefined;
  if (cursor) {
    if (sort === "helpful") {
      const key = decodeCursor(cursor, tag, helpfulKey);
      if (!key) return null;
      after = sql`(${net}, ${reviews.createdAt}, ${reviews.id}) < (${key[0]}, ${key[1]}, ${key[2]})`;
    } else {
      const key = decodeCursor(cursor, tag, newestKey);
      if (!key) return null;
      after = sql`(${reviews.createdAt}, ${reviews.id}) < (${key[0]}, ${key[1]})`;
    }
  }

  const viewerId = c.get("account")?.id ?? null;
  const rows = await createDb(c.env.DB)
    .select({ review: reviews, anonName: users.anonName, myVote: votes.value })
    .from(reviews)
    .innerJoin(users, eq(users.id, reviews.userId))
    .leftJoin(
      votes,
      and(eq(votes.reviewId, reviews.id), eq(votes.userId, viewerId ?? "")),
    )
    .where(and(scoped(reviews, c.get("university").id), options.where, after))
    .orderBy(
      ...(sort === "helpful" ? [desc(net)] : []),
      desc(reviews.createdAt),
      desc(reviews.id),
    )
    .limit(limit + 1);

  const page = toPage(rows, limit, tag, ({ review }) =>
    sort === "helpful"
      ? [review.upvotes - review.downvotes, review.createdAt, review.id]
      : [review.createdAt, review.id],
  );
  return {
    items: page.items.map((row) =>
      toReview(row.review, row.anonName, viewerId, row.myVote),
    ),
    nextCursor: page.nextCursor,
  };
}

const routes = new Hono<TenantEnv>();

routes.get("/", validate("query", reviewListQuery), async (c) => {
  const page = await reviewPage(c, {
    ...c.req.valid("query"),
    tag: "reviews",
    where: eq(reviews.status, "published"),
  });
  return page ? c.json(page) : invalidCursor(c);
});

// Used at the review creation boundary. A targeted conflict is atomic and
// leaves other constraint errors visible to the central error handler.
export async function insertReview(
  db: ReturnType<typeof createDb>,
  input: typeof reviews.$inferInsert,
) {
  const [review] = await db
    .insert(reviews)
    .values(input)
    .onConflictDoNothing({ target: [reviews.userId, reviews.facultyId] })
    .returning();

  if (!review) {
    return {
      status: 409 as const,
      error: {
        code: "ALREADY_REVIEWED",
        message: "You already reviewed this faculty member.",
      },
    };
  }

  return { status: 201 as const, review };
}

export default routes;

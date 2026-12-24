import { and, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { reviews, votes } from "../db/schema";
import { scoped } from "../db/scope";
import { enqueueUpvoteNotification } from "../lib/notifications";
import { refreshKarma } from "../lib/reputation";
import { apiError } from "../middleware/error";
import { accountRequired, type TenantEnv } from "../middleware/tenant";
import { opaqueId, validate } from "../middleware/validate";

const routes = new Hono<TenantEnv>();
const reviewParam = validate("param", z.strictObject({ reviewId: opaqueId }));
type Db = ReturnType<typeof createDb>;

const findReview = async (c: Context<TenantEnv>, db: Db, reviewId: string) =>
  (
    await db
      .select({
        userId: reviews.userId,
        upvotes: reviews.upvotes,
        downvotes: reviews.downvotes,
      })
      .from(reviews)
      .where(
        scoped(
          reviews,
          c.get("university").id,
          and(eq(reviews.id, reviewId), eq(reviews.status, "published")),
        ),
      )
  )[0];

// Counts are recomputed from the vote rows in the same batch as the vote
// write, so concurrent votes can't leave them wrong.
const refreshCounts = (db: Db, reviewId: string) =>
  db
    .update(reviews)
    .set({
      upvotes: sql.raw(
        "(select count(*) from votes v where v.review_id = reviews.id and v.value = 1)",
      ),
      downvotes: sql.raw(
        "(select count(*) from votes v where v.review_id = reviews.id and v.value = -1)",
      ),
    })
    .where(eq(reviews.id, reviewId))
    .returning({ upvotes: reviews.upvotes, downvotes: reviews.downvotes });

const myVote = (db: Db, reviewId: string, userId: string) =>
  db
    .select({ value: votes.value })
    .from(votes)
    .where(and(eq(votes.reviewId, reviewId), eq(votes.userId, userId)));

const notFound = (c: Context<TenantEnv>) =>
  apiError(c, 404, "NOT_FOUND", "Resource not found.");

routes.get("/:reviewId/vote", reviewParam, async (c) => {
  const db = createDb(c.env.DB);
  const { reviewId } = c.req.valid("param");
  const account = c.get("account");
  const review = await findReview(c, db, reviewId);
  if (!review) return notFound(c);
  const [vote] = account ? await myVote(db, reviewId, account.id) : [];
  return c.json({
    upvotes: review.upvotes,
    downvotes: review.downvotes,
    myVote: vote?.value ?? 0,
  });
});

routes.put(
  "/:reviewId/vote",
  reviewParam,
  validate(
    "json",
    z.strictObject({ value: z.union([z.literal(1), z.literal(-1)]) }),
  ),
  async (c) => {
    const account = c.get("account");
    if (!account) return accountRequired(c);
    const { reviewId } = c.req.valid("param");
    const { value } = c.req.valid("json");
    const db = createDb(c.env.DB);

    const review = await findReview(c, db, reviewId);
    if (!review) return notFound(c);
    if (review.userId === account.id) {
      return apiError(
        c,
        403,
        "CANNOT_VOTE_OWN_REVIEW",
        "You cannot vote on your own review.",
      );
    }

    const [, , [counts]] = await db.batch([
      enqueueUpvoteNotification(db, reviewId, account.id, value),
      db
        .insert(votes)
        .values({
          universityId: c.get("university").id,
          userId: account.id,
          reviewId,
          value,
        })
        .onConflictDoUpdate({
          target: [votes.userId, votes.reviewId],
          set: {
            value,
            updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
          },
          // Repeating a vote doesn't make it a new one.
          setWhere: sql`${votes.value} <> excluded.value`,
        }),
      refreshCounts(db, reviewId),
      refreshKarma(db, review.userId),
    ]);
    return c.json({ ...counts, myVote: value });
  },
);

routes.delete("/:reviewId/vote", reviewParam, async (c) => {
  const { reviewId } = c.req.valid("param");
  const db = createDb(c.env.DB);
  const review = await findReview(c, db, reviewId);
  if (!review) return notFound(c);

  const account = c.get("account");
  const [, [counts]] = await db.batch([
    db
      .delete(votes)
      .where(
        and(eq(votes.reviewId, reviewId), eq(votes.userId, account?.id ?? "")),
      ),
    refreshCounts(db, reviewId),
    refreshKarma(db, review.userId),
  ]);
  return c.json({ ...counts, myVote: 0 });
});

export default routes;

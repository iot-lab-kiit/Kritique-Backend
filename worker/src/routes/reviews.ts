import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { FACULTY_STATS } from "../db/faculty-stats";
import { faculty, reviews, users, votes } from "../db/schema";
import { notBlocked, scoped } from "../db/scope";
import { enqueueModeration } from "../lib/moderation";
import {
  decodeCursor,
  invalidCursor,
  pageQuery,
  toPage,
} from "../lib/pagination";
import { checkText } from "../lib/profanity";
import { apiError } from "../middleware/error";
import { accountRequired, type TenantEnv } from "../middleware/tenant";
import { opaqueId, validate } from "../middleware/validate";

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
    .where(
      and(
        scoped(reviews, c.get("university").id),
        notBlocked(viewerId, reviews.userId),
        options.where,
        after,
      ),
    )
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

// Recomputes a faculty member's aggregates from its published reviews. Run it
// in the same batch (one transaction) as the review write, so the numbers
// can't drift from the rows.
// ponytail: other faculty keep their Bayesian score until their next write
// when the university mean moves; recompute in a scheduled job if that drift
// matters.
export function refreshFacultyStats(
  db: ReturnType<typeof createDb>,
  universityId: string,
  facultyId: string,
) {
  const stat = (column: string) => sql.raw(FACULTY_STATS[column]);
  return db
    .update(faculty)
    .set({
      totalRatings: stat("total_ratings"),
      avgRating: stat("avg_rating"),
      bayesianRating: stat("bayesian_rating"),
      teachingSum: stat("teaching_sum"),
      teachingCount: stat("teaching_count"),
      gradingSum: stat("grading_sum"),
      gradingCount: stat("grading_count"),
      attendanceSum: stat("attendance_sum"),
      attendanceCount: stat("attendance_count"),
      approachabilitySum: stat("approachability_sum"),
      approachabilityCount: stat("approachability_count"),
      updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    })
    .where(scoped(faculty, universityId, eq(faculty.id, facultyId)));
}

// Used at the review creation boundary. A targeted conflict is atomic and
// leaves other constraint errors visible to the central error handler.
export async function insertReview(
  db: ReturnType<typeof createDb>,
  input: typeof reviews.$inferInsert,
) {
  const [[review]] = await db.batch([
    db
      .insert(reviews)
      .values(input)
      .onConflictDoNothing({ target: [reviews.userId, reviews.facultyId] })
      .returning(),
    refreshFacultyStats(db, input.universityId, input.facultyId),
    enqueueModeration(db, "review", input.id),
  ]);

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

const text = z.string().trim().min(1);
const score = z.number().int().min(1).max(5);
export const reviewFields = {
  rating: z.number().min(1).max(5),
  feedback: text.max(2000),
  criteria: z
    .strictObject({
      teaching: score.optional(),
      grading: score.optional(),
      attendance: score.optional(),
      approachability: score.optional(),
    })
    .refine((value) => Object.keys(value).length > 0),
  course: text.max(100),
  semester: text.max(50),
};

const createSchema = z.strictObject({
  facultyId: opaqueId,
  ...reviewFields,
  criteria: reviewFields.criteria.optional(),
  course: reviewFields.course.optional(),
  semester: reviewFields.semester.optional(),
});

export const contentRejected = <E extends { Variables: { requestId: string } }>(
  c: Context<E>,
  field: string,
) =>
  apiError(
    c,
    422,
    "CONTENT_REJECTED",
    "The text contains language that isn't allowed.",
    { [field]: "PROHIBITED_LANGUAGE" },
  );

routes.post("/", validate("json", createSchema), async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { facultyId, feedback, criteria, ...rest } = c.req.valid("json");
  const university = c.get("university");
  const db = createDb(c.env.DB);

  const [target] = await db
    .select({ id: faculty.id })
    .from(faculty)
    .where(scoped(faculty, university.id, eq(faculty.id, facultyId)));
  if (!target) return apiError(c, 404, "NOT_FOUND", "Resource not found.");

  const check = checkText(feedback, university.slug);
  if (check.action === "reject") return contentRejected(c, "feedback");

  // Published straight away; the AI check hides it later if it flags it.
  const result = await insertReview(db, {
    id: crypto.randomUUID(),
    universityId: university.id,
    userId: account.id,
    facultyId,
    feedback,
    maskedFeedback: check.action === "mask" ? check.masked : null,
    ...criteria,
    ...rest,
    status: "published",
  });
  if (result.status === 409) {
    return apiError(c, 409, result.error.code, result.error.message);
  }
  return c.json(toReview(result.review, account.anonName, account.id, 0), 201);
});

const reviewParam = validate("param", z.strictObject({ reviewId: opaqueId }));

// The caller's own review, or the error response to send instead. Others'
// unpublished reviews look absent; published ones are visible, so a refusal
// says why.
async function ownReview(
  c: Context<TenantEnv>,
  db: ReturnType<typeof createDb>,
  reviewId: string,
  accountId: string,
) {
  const [review] = await db
    .select()
    .from(reviews)
    .where(scoped(reviews, c.get("university").id, eq(reviews.id, reviewId)));
  const isMine = review?.userId === accountId;
  if (!review || (!isMine && review.status !== "published")) {
    return { error: apiError(c, 404, "NOT_FOUND", "Resource not found.") };
  }
  if (!isMine) {
    return {
      error: apiError(
        c,
        403,
        "FORBIDDEN",
        "You do not have permission to perform this action.",
      ),
    };
  }
  return { review };
}

const updateSchema = z
  .strictObject({
    rating: reviewFields.rating.optional(),
    feedback: reviewFields.feedback.optional(),
    criteria: reviewFields.criteria.optional(),
    course: reviewFields.course.optional(),
    semester: reviewFields.semester.optional(),
  })
  .refine((value) => Object.keys(value).length > 0);

// Edits in place, so a failed edit can't lose the review. Omitted fields, and
// omitted criteria, keep their values.
routes.patch(
  "/:reviewId",
  reviewParam,
  validate("json", updateSchema),
  async (c) => {
    const account = c.get("account");
    if (!account) return accountRequired(c);
    const { reviewId } = c.req.valid("param");
    const { feedback, criteria, ...rest } = c.req.valid("json");
    const university = c.get("university");
    const db = createDb(c.env.DB);

    const found = await ownReview(c, db, reviewId, account.id);
    if (found.error) return found.error;

    let masked: { maskedFeedback?: string | null } = {};
    if (feedback !== undefined) {
      const check = checkText(feedback, university.slug);
      if (check.action === "reject") return contentRejected(c, "feedback");
      masked = {
        maskedFeedback: check.action === "mask" ? check.masked : null,
      };
    }

    // Keeps its status: new text is checked again, and hidden reviews stay
    // hidden until a moderator decides.
    const newText =
      feedback !== undefined && feedback !== found.review.feedback;
    const [[updated], , [vote]] = await db.batch([
      db
        .update(reviews)
        .set({
          ...rest,
          ...criteria,
          ...(feedback !== undefined && { feedback }),
          ...masked,
          updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
        })
        .where(
          scoped(
            reviews,
            university.id,
            and(eq(reviews.id, reviewId), eq(reviews.userId, account.id)),
          ),
        )
        .returning(),
      refreshFacultyStats(db, university.id, found.review.facultyId),
      db
        .select({ value: votes.value })
        .from(votes)
        .where(and(eq(votes.reviewId, reviewId), eq(votes.userId, account.id))),
      ...(newText ? [enqueueModeration(db, "review", reviewId)] : []),
    ]);
    if (!updated) return apiError(c, 404, "NOT_FOUND", "Resource not found.");
    return c.json(
      toReview(updated, account.anonName, account.id, vote?.value ?? null),
    );
  },
);

routes.delete("/:reviewId", reviewParam, async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { reviewId } = c.req.valid("param");
  const university = c.get("university");
  const db = createDb(c.env.DB);

  const found = await ownReview(c, db, reviewId, account.id);
  if (found.error) return found.error;

  // Votes, replies and reports go with it (ON DELETE CASCADE).
  await db.batch([
    db
      .delete(reviews)
      .where(
        scoped(
          reviews,
          university.id,
          and(eq(reviews.id, reviewId), eq(reviews.userId, account.id)),
        ),
      ),
    refreshFacultyStats(db, university.id, found.review.facultyId),
  ]);
  return c.body(null, 204);
});

export default routes;

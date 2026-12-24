import { and, eq, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { replies, reports, reviews, users } from "../db/schema";
import { scoped } from "../db/scope";
import type { Env } from "../env";
import { refreshKarma } from "../lib/reputation";
import { apiError } from "../middleware/error";
import { accountRequired, type TenantEnv } from "../middleware/tenant";
import { opaqueId, validate } from "../middleware/validate";
import { refreshReplyCount } from "./replies";
import { refreshFacultyStats } from "./reviews";

const routes = new Hono<TenantEnv>();

const reportSchema = z.strictObject({
  targetType: z.enum(["review", "reply", "user"]),
  targetId: opaqueId,
  reason: z.enum(["harassment", "personalInfo", "falseInfo", "spam", "other"]),
  note: z.string().trim().min(1).max(1000).optional(),
});

// Published content with this many distinct reports is hidden until a
// moderator looks at it. Override per environment with REPORT_HIDE_THRESHOLD.
export const DEFAULT_HIDE_THRESHOLD = 5;
function hideThreshold(env: Env) {
  const value = Number(env.REPORT_HIDE_THRESHOLD);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_HIDE_THRESHOLD;
}

// The target's author, if the caller can see the target.
async function findTarget(
  c: Context<TenantEnv>,
  targetType: "review" | "reply" | "user",
  targetId: string,
): Promise<
  { authorId: string; facultyId?: string; reviewId?: string } | undefined
> {
  const db = createDb(c.env.DB);
  const universityId = c.get("university").id;
  if (targetType === "user") {
    const [row] = await db
      .select({ authorId: users.id })
      .from(users)
      .where(scoped(users, universityId, eq(users.id, targetId)));
    return row;
  }
  if (targetType === "review") {
    const [row] = await db
      .select({ authorId: reviews.userId, facultyId: reviews.facultyId })
      .from(reviews)
      .where(
        scoped(
          reviews,
          universityId,
          and(eq(reviews.id, targetId), eq(reviews.status, "published")),
        ),
      );
    return row;
  }
  const [row] = await db
    .select({ authorId: replies.userId, reviewId: replies.reviewId })
    .from(replies)
    .innerJoin(
      reviews,
      and(eq(reviews.id, replies.reviewId), eq(reviews.status, "published")),
    )
    .where(
      scoped(
        replies,
        universityId,
        and(eq(replies.id, targetId), eq(replies.status, "published")),
      ),
    );
  return row;
}

routes.post("/", validate("json", reportSchema), async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { targetType, targetId, reason, note } = c.req.valid("json");
  const target = await findTarget(c, targetType, targetId);
  if (!target) return apiError(c, 404, "NOT_FOUND", "Resource not found.");
  if (target.authorId === account.id) {
    return apiError(c, 403, "FORBIDDEN", "You cannot report yourself.");
  }

  const db = createDb(c.env.DB);
  const universityId = c.get("university").id;
  const threshold = hideThreshold(c.env);
  const reported = (column: SQL) =>
    sql`(select count(*) from ${reports} where ${column} = ${targetId}) >= ${threshold}`;
  const hide: BatchItem<"sqlite">[] = [];
  if (targetType === "review" && target.facultyId) {
    hide.push(
      db
        .update(reviews)
        .set({ status: "hidden" })
        .where(
          and(
            eq(reviews.id, targetId),
            eq(reviews.status, "published"),
            reported(sql`${reports.targetReviewId}`),
          ),
        ),
      refreshFacultyStats(db, universityId, target.facultyId),
      refreshKarma(db, target.authorId),
    );
  }
  if (targetType === "reply" && target.reviewId) {
    hide.push(
      db
        .update(replies)
        .set({ status: "hidden" })
        .where(
          and(
            eq(replies.id, targetId),
            eq(replies.status, "published"),
            reported(sql`${reports.targetReplyId}`),
          ),
        ),
      refreshReplyCount(db, target.reviewId),
    );
  }

  // Insert, then hide at the threshold, in one transaction.
  const [inserted] = await db.batch([
    db
      .insert(reports)
      .values({
        id: crypto.randomUUID(),
        universityId,
        reporterId: account.id,
        targetType,
        targetReviewId: targetType === "review" ? targetId : null,
        targetReplyId: targetType === "reply" ? targetId : null,
        targetUserId: targetType === "user" ? targetId : null,
        reason,
        note: note ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: reports.id }),
    ...hide,
  ] as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
  const [report] = inserted as { id: string }[];
  if (!report) {
    return apiError(
      c,
      409,
      "ALREADY_REPORTED",
      "You have already reported this.",
    );
  }
  return c.json({ id: report.id }, 201);
});

export default routes;

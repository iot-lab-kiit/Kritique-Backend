import { and, asc, eq, or, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { replies, reviews } from "../db/schema";
import { notBlocked, scoped } from "../db/scope";
import { enqueueModeration } from "../lib/moderation";
import { enqueueReplyNotification } from "../lib/notifications";
import {
  decodeCursor,
  invalidCursor,
  pageQuery,
  toPage,
} from "../lib/pagination";
import { checkText } from "../lib/profanity";
import {
  type AuthorRow,
  readAuthor,
  readAuthors,
  toAuthor,
} from "../lib/reputation";
import { apiError } from "../middleware/error";
import {
  type Account,
  accountRequired,
  type TenantEnv,
} from "../middleware/tenant";
import { opaqueId, validate } from "../middleware/validate";
import { contentRejected } from "./reviews";

const routes = new Hono<TenantEnv>();
type Db = ReturnType<typeof createDb>;
type ReplyRow = typeof replies.$inferSelect;

const reviewParam = validate("param", z.strictObject({ reviewId: opaqueId }));
const replyParam = validate("param", z.strictObject({ replyId: opaqueId }));
const replyBody = validate(
  "json",
  z.strictObject({ text: z.string().trim().min(1).max(1000) }),
);
const cursorKey = z.tuple([z.string(), z.string()]);
const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

// Others see the masked text; the author sees what they wrote.
function toReply(row: ReplyRow, author: AuthorRow, viewerId: string | null) {
  const isMine = row.userId === viewerId;
  return {
    id: row.id,
    reviewId: row.reviewId,
    author: toAuthor(row.userId, author),
    text: isMine ? row.text : (row.maskedText ?? row.text),
    status: row.status,
    isMine,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const notFound = (c: Context<TenantEnv>) =>
  apiError(c, 404, "NOT_FOUND", "Resource not found.");

// Published replies, plus the caller's own in any moderation state.
const visibleTo = (viewerId: string | null) =>
  or(eq(replies.status, "published"), eq(replies.userId, viewerId ?? ""));

const publishedReview = async (
  c: Context<TenantEnv>,
  db: Db,
  reviewId: string,
) =>
  (
    await db
      .select({ id: reviews.id })
      .from(reviews)
      .where(
        scoped(
          reviews,
          c.get("university").id,
          and(eq(reviews.id, reviewId), eq(reviews.status, "published")),
        ),
      )
  )[0];

// Recomputed in the same batch as the reply write.
export const refreshReplyCount = (db: Db, reviewId: string) =>
  db
    .update(reviews)
    .set({
      replyCount: sql.raw(
        "(select count(*) from replies p where p.review_id = reviews.id and p.status = 'published')",
      ),
    })
    .where(eq(reviews.id, reviewId));

function checked(c: Context<TenantEnv>, text: string) {
  const check = checkText(text, c.get("university").slug);
  if (check.action === "reject") return null;
  return { text, maskedText: check.action === "mask" ? check.masked : null };
}

routes.get(
  "/reviews/:reviewId/replies",
  reviewParam,
  validate("query", z.strictObject(pageQuery)),
  async (c) => {
    const { reviewId } = c.req.valid("param");
    const { limit = 20, cursor } = c.req.valid("query");
    const tag = `replies:${reviewId}`;
    const key = cursor ? decodeCursor(cursor, tag, cursorKey) : null;
    if (cursor && !key) return invalidCursor(c);

    const db = createDb(c.env.DB);
    if (!(await publishedReview(c, db, reviewId))) return notFound(c);

    const viewerId = c.get("account")?.id ?? null;
    const rows = await db
      .select({ reply: replies })
      .from(replies)
      .where(
        scoped(
          replies,
          c.get("university").id,
          eq(replies.reviewId, reviewId),
          visibleTo(viewerId),
          notBlocked(viewerId, replies.userId),
          key
            ? sql`(${replies.createdAt}, ${replies.id}) > (${key[0]}, ${key[1]})`
            : undefined,
        ),
      )
      .orderBy(asc(replies.createdAt), asc(replies.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, tag, ({ reply }) => [
      reply.createdAt,
      reply.id,
    ]);
    const authorOf = await readAuthors(
      db,
      page.items.map(({ reply }) => reply.userId),
    );
    return c.json({
      items: page.items.map((row) =>
        toReply(row.reply, authorOf(row.reply.userId), viewerId),
      ),
      nextCursor: page.nextCursor,
    });
  },
);

routes.post("/reviews/:reviewId/replies", reviewParam, replyBody, async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { reviewId } = c.req.valid("param");
  const db = createDb(c.env.DB);
  if (!(await publishedReview(c, db, reviewId))) return notFound(c);

  const text = checked(c, c.req.valid("json").text);
  if (!text) return contentRejected(c, "text");

  // Published straight away; the AI check hides it later if it flags it.
  const replyId = crypto.randomUUID();
  const [[reply]] = await db.batch([
    db
      .insert(replies)
      .values({
        id: replyId,
        universityId: c.get("university").id,
        reviewId,
        userId: account.id,
        ...text,
        status: "published",
      })
      .returning(),
    refreshReplyCount(db, reviewId),
    enqueueModeration(db, "reply", replyId),
    enqueueReplyNotification(db, replyId),
  ]);
  return c.json(
    toReply(reply, await readAuthor(db, account.id), account.id),
    201,
  );
});

// A reply the caller can see (its review is published too), or undefined.
async function visibleReply(c: Context<TenantEnv>, db: Db, replyId: string) {
  const viewerId = c.get("account")?.id ?? null;
  const [row] = await db
    .select({ reply: replies })
    .from(replies)
    .innerJoin(
      reviews,
      and(eq(reviews.id, replies.reviewId), eq(reviews.status, "published")),
    )
    .where(
      scoped(
        replies,
        c.get("university").id,
        eq(replies.id, replyId),
        notBlocked(viewerId, replies.userId),
      ),
    );
  if (!row) return undefined;
  const visible =
    row.reply.status === "published" || row.reply.userId === viewerId;
  return visible ? row : undefined;
}

// The caller's own reply, or the error to send instead.
async function ownReply(
  c: Context<TenantEnv>,
  db: Db,
  replyId: string,
  account: Account,
) {
  const row = await visibleReply(c, db, replyId);
  if (!row) return { error: notFound(c) };
  if (row.reply.userId !== account.id) {
    return {
      error: apiError(
        c,
        403,
        "FORBIDDEN",
        "You do not have permission to perform this action.",
      ),
    };
  }
  return { reply: row.reply };
}

routes.get("/replies/:replyId", replyParam, async (c) => {
  const db = createDb(c.env.DB);
  const row = await visibleReply(c, db, c.req.valid("param").replyId);
  if (!row) return notFound(c);
  const author = await readAuthor(db, row.reply.userId);
  return c.json(toReply(row.reply, author, c.get("account")?.id ?? null));
});

routes.patch("/replies/:replyId", replyParam, replyBody, async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { replyId } = c.req.valid("param");
  const db = createDb(c.env.DB);
  const found = await ownReply(c, db, replyId, account);
  if (found.error) return found.error;

  const text = checked(c, c.req.valid("json").text);
  if (!text) return contentRejected(c, "text");
  const [[reply]] = await db.batch([
    db
      .update(replies)
      .set({ ...text, updatedAt: now })
      .where(and(eq(replies.id, replyId), eq(replies.userId, account.id)))
      .returning(),
    refreshReplyCount(db, found.reply.reviewId),
    ...(text.text !== found.reply.text
      ? [enqueueModeration(db, "reply", replyId)]
      : []),
  ]);
  return c.json(toReply(reply, await readAuthor(db, account.id), account.id));
});

routes.delete("/replies/:replyId", replyParam, async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { replyId } = c.req.valid("param");
  const db = createDb(c.env.DB);
  const found = await ownReply(c, db, replyId, account);
  if (found.error) return found.error;

  await db.batch([
    db
      .delete(replies)
      .where(and(eq(replies.id, replyId), eq(replies.userId, account.id))),
    refreshReplyCount(db, found.reply.reviewId),
  ]);
  return c.body(null, 204);
});

export default routes;

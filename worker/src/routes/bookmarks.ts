import { and, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { bookmarks, faculty } from "../db/schema";
import { scoped } from "../db/scope";
import {
  decodeCursor,
  invalidCursor,
  pageQuery,
  toPage,
} from "../lib/pagination";
import { apiError } from "../middleware/error";
import { accountRequired, type TenantEnv } from "../middleware/tenant";
import { opaqueId, validate } from "../middleware/validate";

const routes = new Hono<TenantEnv>();
const facultyParam = validate("param", z.strictObject({ facultyId: opaqueId }));
const bookmarkKey = z.tuple([z.string(), z.string()]);

// Most recently saved first.
routes.get("/", validate("query", z.strictObject(pageQuery)), async (c) => {
  const { limit = 20, cursor } = c.req.valid("query");
  const key = cursor ? decodeCursor(cursor, "bookmarks", bookmarkKey) : null;
  if (cursor && !key) return invalidCursor(c);

  const account = c.get("account");
  if (!account) return c.json({ items: [], nextCursor: null });

  const rows = await createDb(c.env.DB)
    .select({
      facultyId: bookmarks.facultyId,
      createdAt: bookmarks.createdAt,
    })
    .from(bookmarks)
    .where(
      scoped(
        bookmarks,
        c.get("university").id,
        eq(bookmarks.userId, account.id),
        key
          ? sql`(${bookmarks.createdAt}, ${bookmarks.facultyId}) < (${key[0]}, ${key[1]})`
          : undefined,
      ),
    )
    .orderBy(desc(bookmarks.createdAt), desc(bookmarks.facultyId))
    .limit(limit + 1);
  const page = toPage(rows, limit, "bookmarks", (row) => [
    row.createdAt,
    row.facultyId,
  ]);
  return c.json({
    items: page.items.map(({ facultyId }) => ({ facultyId })),
    nextCursor: page.nextCursor,
  });
});

// Saving again is a no-op, so the original position in the list is kept.
routes.put("/:facultyId", facultyParam, async (c) => {
  const account = c.get("account");
  if (!account) return accountRequired(c);
  const { facultyId } = c.req.valid("param");
  const universityId = c.get("university").id;
  const db = createDb(c.env.DB);

  const [exists] = await db
    .select({ id: faculty.id })
    .from(faculty)
    .where(scoped(faculty, universityId, eq(faculty.id, facultyId)));
  if (!exists) return apiError(c, 404, "NOT_FOUND", "Resource not found.");

  await db
    .insert(bookmarks)
    .values({ universityId, userId: account.id, facultyId })
    .onConflictDoNothing();
  return c.body(null, 204);
});

routes.delete("/:facultyId", facultyParam, async (c) => {
  const account = c.get("account");
  if (account) {
    const { facultyId } = c.req.valid("param");
    await createDb(c.env.DB)
      .delete(bookmarks)
      .where(
        and(
          eq(bookmarks.userId, account.id),
          eq(bookmarks.facultyId, facultyId),
        ),
      );
  }
  return c.body(null, 204);
});

export default routes;

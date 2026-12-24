import { and, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb, type Db } from "../db/client";
import { faculty, facultyReactions } from "../db/schema";
import { scoped } from "../db/scope";
import { apiError } from "../middleware/error";
import { accountRequired, type TenantEnv } from "../middleware/tenant";
import { opaqueId, validate } from "../middleware/validate";

const routes = new Hono<TenantEnv>();
const facultyParam = validate("param", z.strictObject({ facultyId: opaqueId }));
const counts = { likes: faculty.likes, dislikes: faculty.dislikes };

const findFaculty = async (c: Context<TenantEnv>, db: Db, facultyId: string) =>
  (
    await db
      .select(counts)
      .from(faculty)
      .where(scoped(faculty, c.get("university").id, eq(faculty.id, facultyId)))
  )[0];

// Counts are recomputed from the reaction rows in the same batch as the
// write, so concurrent reactions can't leave them wrong.
const refreshCounts = (db: Db, facultyId: string) =>
  db
    .update(faculty)
    .set({
      likes: sql.raw(
        "(select count(*) from faculty_reactions r where r.faculty_id = faculty.id and r.type = 'like')",
      ),
      dislikes: sql.raw(
        "(select count(*) from faculty_reactions r where r.faculty_id = faculty.id and r.type = 'dislike')",
      ),
    })
    .where(eq(faculty.id, facultyId))
    .returning(counts);

const mine = (facultyId: string, userId: string) =>
  and(
    eq(facultyReactions.facultyId, facultyId),
    eq(facultyReactions.userId, userId),
  );

const notFound = (c: Context<TenantEnv>) =>
  apiError(c, 404, "NOT_FOUND", "Resource not found.");

routes.get("/:facultyId/reactions", facultyParam, async (c) => {
  const { facultyId } = c.req.valid("param");
  const db = createDb(c.env.DB);
  const found = await findFaculty(c, db, facultyId);
  if (!found) return notFound(c);
  const account = c.get("account");
  const [reaction] = account
    ? await db
        .select({ type: facultyReactions.type })
        .from(facultyReactions)
        .where(mine(facultyId, account.id))
    : [];
  return c.json({ ...found, myReaction: reaction?.type ?? null });
});

routes.put(
  "/:facultyId/reactions",
  facultyParam,
  validate("json", z.strictObject({ type: z.enum(["like", "dislike"]) })),
  async (c) => {
    const account = c.get("account");
    if (!account) return accountRequired(c);
    const { facultyId } = c.req.valid("param");
    const { type } = c.req.valid("json");
    const db = createDb(c.env.DB);
    if (!(await findFaculty(c, db, facultyId))) return notFound(c);

    const [, [updated]] = await db.batch([
      db
        .insert(facultyReactions)
        .values({
          universityId: c.get("university").id,
          userId: account.id,
          facultyId,
          type,
        })
        .onConflictDoUpdate({
          target: [facultyReactions.userId, facultyReactions.facultyId],
          set: {
            type,
            updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
          },
        }),
      refreshCounts(db, facultyId),
    ]);
    return c.json({ ...updated, myReaction: type });
  },
);

routes.delete("/:facultyId/reactions", facultyParam, async (c) => {
  const { facultyId } = c.req.valid("param");
  const db = createDb(c.env.DB);
  if (!(await findFaculty(c, db, facultyId))) return notFound(c);
  const account = c.get("account");
  if (account) {
    await db.batch([
      db.delete(facultyReactions).where(mine(facultyId, account.id)),
      refreshCounts(db, facultyId),
    ]);
  }
  return c.body(null, 204);
});

export default routes;

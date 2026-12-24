import { and, asc, desc, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb, type Db } from "../db/client";
import { faculty, facultySuggestions } from "../db/schema";
import { scoped } from "../db/scope";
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
import { toFaculty } from "./faculty";
import { contentRejected } from "./reviews";

const DAY_MS = 86_400_000;
const DAILY_LIMIT = 5;

/** The name without titles, case, punctuation or extra spaces. */
export const nameKey = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(?:(?:dr|prof|professor|mr|mrs|ms|miss)(?: |$))+/, "");

const fields = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((name) => /\p{L}/u.test(nameKey(name))),
  department: z.string().trim().min(1).max(100),
};

// ponytail: compares against every name in the university (about 600 at KIIT).
// Store the key on `faculty` if a list grows to many thousands.
async function isListed(db: Db, universityId: string, key: string) {
  const rows = await db
    .select({ name: faculty.name })
    .from(faculty)
    .where(scoped(faculty, universityId));
  return rows.some((row) => nameKey(row.name) === key);
}

const alreadyListed = (c: Context<TenantEnv>) =>
  apiError(c, 409, "FACULTY_EXISTS", "This faculty member is already listed.");

const routes = new Hono<TenantEnv>();

routes.post(
  "/",
  validate(
    "json",
    z.strictObject({ ...fields, department: fields.department.optional() }),
  ),
  async (c) => {
    const account = c.get("account");
    if (!account) return accountRequired(c);
    const { name, department } = c.req.valid("json");
    const university = c.get("university");
    const db = createDb(c.env.DB);

    // The caller's fifth most recent suggestion: the limit is spent until it
    // is a day old.
    const [fifth] = await db
      .select({ createdAt: facultySuggestions.createdAt })
      .from(facultySuggestions)
      .where(eq(facultySuggestions.userId, account.id))
      .orderBy(desc(facultySuggestions.createdAt))
      .limit(1)
      .offset(DAILY_LIMIT - 1);
    const waitMs = fifth
      ? Date.parse(fifth.createdAt) + DAY_MS - Date.now()
      : 0;
    if (waitMs > 0) {
      c.header("Retry-After", String(Math.ceil(waitMs / 1000)));
      return apiError(c, 429, "RATE_LIMITED", "Try again later.");
    }

    // Milder matches pass: they can be real names, and an admin reads them.
    for (const [field, text] of Object.entries({ name, department })) {
      if (text && checkText(text, university.slug).action === "reject") {
        return contentRejected(c, field);
      }
    }

    const key = nameKey(name);
    if (await isListed(db, university.id, key)) return alreadyListed(c);

    // The unique index on pending names settles simultaneous requests.
    const [created] = await db
      .insert(facultySuggestions)
      .values({
        id: crypto.randomUUID(),
        universityId: university.id,
        userId: account.id,
        name,
        nameKey: key,
        department,
      })
      .onConflictDoNothing()
      .returning({ id: facultySuggestions.id });
    if (!created) {
      return apiError(
        c,
        409,
        "ALREADY_SUGGESTED",
        "This faculty member was already suggested.",
      );
    }
    return c.json(created, 201);
  },
);

export default routes;

/** Mounted under /v2/admin, behind `requireAdmin`. */
export const adminFacultySuggestions = new Hono<TenantEnv>();

const listQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(["pending", "approved", "rejected"]).default("pending"),
});
const listKey = z.tuple([z.string(), z.string()]);

// Oldest first. Leaves out who made the suggestion.
adminFacultySuggestions.get("/", validate("query", listQuery), async (c) => {
  const { limit = 20, cursor, status } = c.req.valid("query");
  const tag = `suggestions:${status}`;
  const key = cursor ? decodeCursor(cursor, tag, listKey) : null;
  if (cursor && !key) return invalidCursor(c);

  const { id, name, department, facultyId, createdAt, decidedAt } =
    facultySuggestions;
  const rows = await createDb(c.env.DB)
    .select({
      id,
      name,
      department,
      status: facultySuggestions.status,
      facultyId,
      createdAt,
      decidedAt,
    })
    .from(facultySuggestions)
    .where(
      scoped(
        facultySuggestions,
        c.get("university").id,
        eq(facultySuggestions.status, status),
        key ? sql`(${createdAt}, ${id}) > (${key[0]}, ${key[1]})` : undefined,
      ),
    )
    .orderBy(asc(createdAt), asc(id))
    .limit(limit + 1);
  return c.json(toPage(rows, limit, tag, (row) => [row.createdAt, row.id]));
});

const suggestionParam = validate(
  "param",
  z.strictObject({ suggestionId: opaqueId }),
);

// This university's suggestion if it is still open, or the error to send.
async function openSuggestion(c: Context<TenantEnv>, db: Db, id: string) {
  const [suggestion] = await db
    .select()
    .from(facultySuggestions)
    .where(
      scoped(
        facultySuggestions,
        c.get("university").id,
        eq(facultySuggestions.id, id),
      ),
    );
  if (!suggestion) {
    return { error: apiError(c, 404, "NOT_FOUND", "Resource not found.") };
  }
  if (suggestion.status !== "pending") return { error: alreadyDecided(c) };
  return { suggestion };
}

const alreadyDecided = (c: Context<TenantEnv>) =>
  apiError(c, 409, "ALREADY_DECIDED", "This suggestion was already decided.");

const decide = (
  c: Context<TenantEnv>,
  db: Db,
  id: string,
  result: { status: "approved"; facultyId: string } | { status: "rejected" },
) =>
  db
    .update(facultySuggestions)
    .set({
      ...result,
      decidedBy: c.get("account")?.id,
      decidedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(facultySuggestions.id, id),
        eq(facultySuggestions.status, "pending"),
      ),
    )
    .returning({ id: facultySuggestions.id });

adminFacultySuggestions.post(
  "/:suggestionId/approve",
  suggestionParam,
  validate(
    "json",
    z.strictObject({
      name: fields.name.optional(),
      department: fields.department.optional(),
    }),
  ),
  async (c) => {
    const { suggestionId } = c.req.valid("param");
    const db = createDb(c.env.DB);
    const { suggestion, error } = await openSuggestion(c, db, suggestionId);
    if (error) return error;

    const { name = suggestion.name, department = suggestion.department } =
      c.req.valid("json");
    const { universityId } = suggestion;
    if (await isListed(db, universityId, nameKey(name))) {
      return alreadyListed(c);
    }

    // One transaction. The insert reads the suggestion again, so a second
    // approval at the same moment adds nobody.
    const facultyId = crypto.randomUUID();
    const [, , [created]] = await db.batch([
      db.run(sql`
        insert into faculty (id, university_id, name, department)
        select ${facultyId}, university_id, ${name}, ${department}
        from faculty_suggestions
        where id = ${suggestionId} and status = 'pending'`),
      decide(c, db, suggestionId, { status: "approved", facultyId }),
      db.select().from(faculty).where(eq(faculty.id, facultyId)),
    ]);
    return created ? c.json(toFaculty(created), 201) : alreadyDecided(c);
  },
);

adminFacultySuggestions.post(
  "/:suggestionId/reject",
  suggestionParam,
  async (c) => {
    const { suggestionId } = c.req.valid("param");
    const db = createDb(c.env.DB);
    const { error } = await openSuggestion(c, db, suggestionId);
    if (error) return error;
    const [rejected] = await decide(c, db, suggestionId, {
      status: "rejected",
    });
    return rejected ? c.body(null, 204) : alreadyDecided(c);
  },
);

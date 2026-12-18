import { and, asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { faculty, reviews } from "../db/schema";
import { scoped } from "../db/scope";
import {
  decodeCursor,
  invalidCursor,
  pageQuery,
  toPage,
} from "../lib/pagination";
import { apiError } from "../middleware/error";
import type { TenantEnv } from "../middleware/tenant";
import { validate } from "../middleware/validate";
import { reviewListQuery, reviewPage } from "./reviews";

const routes = new Hono<TenantEnv>();
export const opaqueId = z.string().min(1).max(128);

type FacultyRow = typeof faculty.$inferSelect;
const average = (sum: number, count: number) =>
  count ? Math.round((sum / count) * 100) / 100 : undefined;

export function toFaculty(row: FacultyRow) {
  const criteria = Object.fromEntries(
    Object.entries({
      teaching: average(row.teachingSum, row.teachingCount),
      grading: average(row.gradingSum, row.gradingCount),
      attendance: average(row.attendanceSum, row.attendanceCount),
      approachability: average(
        row.approachabilitySum,
        row.approachabilityCount,
      ),
    }).filter(([, value]) => value !== undefined),
  );
  return {
    id: row.id,
    name: row.name,
    department: row.department,
    photoUrl: row.photoUrl,
    ...(row.experience !== null && { experience: row.experience }),
    avgRating: row.avgRating,
    totalRatings: row.totalRatings,
    ...(Object.keys(criteria).length > 0 && { criteriaAverages: criteria }),
  };
}

const facultyKey = z.tuple([z.string(), z.string()]);

routes.get("/", validate("query", z.strictObject(pageQuery)), async (c) => {
  const { limit = 20, cursor } = c.req.valid("query");
  const key = cursor ? decodeCursor(cursor, "faculty", facultyKey) : null;
  if (cursor && !key) return invalidCursor(c);

  const rows = await createDb(c.env.DB)
    .select()
    .from(faculty)
    .where(
      scoped(
        faculty,
        c.get("university").id,
        key
          ? sql`(${faculty.name}, ${faculty.id}) > (${key[0]}, ${key[1]})`
          : undefined,
      ),
    )
    .orderBy(asc(faculty.name), asc(faculty.id))
    .limit(limit + 1);
  const page = toPage(rows, limit, "faculty", (row) => [row.name, row.id]);
  return c.json({
    items: page.items.map(toFaculty),
    nextCursor: page.nextCursor,
  });
});

const facultyParam = validate("param", z.strictObject({ facultyId: opaqueId }));

routes.get("/:facultyId", facultyParam, async (c) => {
  const { facultyId } = c.req.valid("param");
  const [row] = await createDb(c.env.DB)
    .select()
    .from(faculty)
    .where(scoped(faculty, c.get("university").id, eq(faculty.id, facultyId)));
  return row
    ? c.json(toFaculty(row))
    : apiError(c, 404, "NOT_FOUND", "Resource not found.");
});

routes.get(
  "/:facultyId/reviews",
  facultyParam,
  validate("query", reviewListQuery),
  async (c) => {
    const { facultyId } = c.req.valid("param");
    const [exists] = await createDb(c.env.DB)
      .select({ id: faculty.id })
      .from(faculty)
      .where(
        scoped(faculty, c.get("university").id, eq(faculty.id, facultyId)),
      );
    if (!exists) return apiError(c, 404, "NOT_FOUND", "Resource not found.");

    const page = await reviewPage(c, {
      ...c.req.valid("query"),
      tag: `faculty:${facultyId}`,
      where: and(
        eq(reviews.facultyId, facultyId),
        eq(reviews.status, "published"),
      ),
    });
    return page ? c.json(page) : invalidCursor(c);
  },
);

export default routes;

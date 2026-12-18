import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { faculty } from "../db/schema";
import { scoped } from "../db/scope";
import { apiError } from "../middleware/error";
import type { TenantEnv } from "../middleware/tenant";
import { validate } from "../middleware/validate";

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

routes.get(
  "/:facultyId",
  validate("param", z.strictObject({ facultyId: opaqueId })),
  async (c) => {
    const { facultyId } = c.req.valid("param");
    const [row] = await createDb(c.env.DB)
      .select()
      .from(faculty)
      .where(
        scoped(faculty, c.get("university").id, eq(faculty.id, facultyId)),
      );
    return row
      ? c.json(toFaculty(row))
      : apiError(c, 404, "NOT_FOUND", "Resource not found.");
  },
);

export default routes;

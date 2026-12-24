import { and, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { html } from "hono/html";
import { PLAY_STORE_URL } from "../constants/app";
import { createDb } from "../db/client";
import { faculty, universities } from "../db/schema";
import { renderPage } from "../lib/page";
import type { WorkerEnv } from "../middleware/error";

const routes = new Hono<WorkerEnv>();

function teacherPage(
  c: Context<WorkerEnv>,
  status: 200 | 404,
  { title, lines }: { title: string; lines: string[] },
) {
  // Shared by link only: teachers' ratings shouldn't show up in web searches.
  c.header("X-Robots-Tag", "noindex");
  return renderPage(c, {
    title,
    description: lines.join(" · "),
    status,
    centered: true,
    body: html`<h1>${title}</h1>
${lines.map((line) => html`<p>${line}</p>`)}
<a class="button" href="${PLAY_STORE_URL}">Get Kritique on Google Play</a>`,
  });
}

// Where a shared link lands when the app isn't installed. Public on purpose,
// so it shows only the name, university and rating, never a review.
routes.get("/:facultyId", async (c) => {
  const [row] = await createDb(c.env.DB)
    .select({
      name: faculty.name,
      avgRating: faculty.avgRating,
      totalRatings: faculty.totalRatings,
      university: universities.shortName,
    })
    .from(faculty)
    .innerJoin(universities, eq(universities.id, faculty.universityId))
    .where(
      and(
        eq(faculty.id, c.req.param("facultyId")),
        eq(universities.status, "active"),
      ),
    );
  if (!row) {
    return teacherPage(c, 404, {
      title: "Teacher not found",
      lines: ["This link is wrong, or the teacher is no longer listed."],
    });
  }
  const { name, avgRating, totalRatings, university } = row;
  return teacherPage(c, 200, {
    title: name,
    lines: [
      university,
      totalRatings === 0
        ? "No reviews yet"
        : `${avgRating.toFixed(1)} out of 5 from ${totalRatings} ${totalRatings === 1 ? "review" : "reviews"}`,
    ],
  });
});

export default routes;

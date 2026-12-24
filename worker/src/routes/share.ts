import { and, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { html } from "hono/html";
import { PLAY_STORE_URL } from "../constants/app";
import { createDb } from "../db/client";
import { faculty, universities } from "../db/schema";
import type { WorkerEnv } from "../middleware/error";

const routes = new Hono<WorkerEnv>();

// `html` escapes every value put into it.
function page(
  c: Context<WorkerEnv>,
  status: 200 | 404,
  content: { title: string; lines: string[] },
) {
  const { title, lines } = content;
  c.header("Cache-Control", "public, max-age=300");
  // The page has no scripts, images or forms, so nothing else may load.
  c.header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  // Shared by link only: teachers' ratings shouldn't show up in web searches.
  c.header("X-Robots-Tag", "noindex");
  return c.html(
    html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | Kritique</title>
<meta property="og:site_name" content="Kritique">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${lines.join(" · ")}">
<style>
:root { color-scheme: light dark }
body { font: 18px/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-content: center; text-align: center; padding: 24px; box-sizing: border-box }
h1 { font-size: 28px; line-height: 1.2; margin: 0 0 8px; overflow-wrap: anywhere }
p { margin: 0 0 8px }
a { display: inline-block; margin-top: 24px; padding: 12px 24px; border-radius: 24px; background: #1a56db; color: #fff; text-decoration: none; font-weight: 600 }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
${lines.map((line) => html`<p>${line}</p>`)}
<a href="${PLAY_STORE_URL}">Get Kritique on Google Play</a>
</main>
</body>
</html>`,
    status,
  );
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
    return page(c, 404, {
      title: "Teacher not found",
      lines: ["This link is wrong, or the teacher is no longer listed."],
    });
  }
  const { name, avgRating, totalRatings, university } = row;
  return page(c, 200, {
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

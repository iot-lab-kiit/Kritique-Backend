import { zValidator } from "@hono/zod-validator";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { universities, universityDomains } from "../db/schema";
import { apiError, type WorkerEnv } from "../middleware/error";

const directory = new Hono<WorkerEnv>();
const querySchema = z.strictObject({
  limit: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(50))
    .optional(),
  cursor: z.string().min(1).max(512).optional(),
});

function encodeCursor(slug: string) {
  const bytes = new TextEncoder().encode(slug);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCursor(cursor: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    const bytes = Uint8Array.from(
      atob(cursor.replace(/-/g, "+").replace(/_/g, "/")),
      (char) => char.charCodeAt(0),
    );
    const slug = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return slug && encodeCursor(slug) === cursor ? slug : null;
  } catch {
    return null;
  }
}

const cacheControl = "public, max-age=300";
directory.get(
  "/",
  zValidator("query", querySchema, (result, c) => {
    if (!result.success) {
      const fields = Object.fromEntries(
        result.error.issues.map((issue) => [
          String(issue.path[0] ?? "query"),
          "INVALID",
        ]),
      );
      return apiError(
        c as Context<WorkerEnv>,
        400,
        "VALIDATION_FAILED",
        "Check the query parameters.",
        fields,
      );
    }
  }),
  async (c) => {
    const { limit = 20, cursor } = c.req.valid("query");
    const slug = cursor ? decodeCursor(cursor) : null;
    if (cursor && slug === null) {
      return apiError(c, 400, "VALIDATION_FAILED", "The cursor is invalid.", {
        cursor: "INVALID",
      });
    }

    // The response is public. Normalize request keys, and never put request
    // headers or request IDs into the cache.
    const cacheUrl = new URL(c.req.url);
    cacheUrl.search = "";
    cacheUrl.searchParams.set("limit", String(limit));
    if (cursor) cacheUrl.searchParams.set("cursor", cursor);
    const cacheKey = new Request(cacheUrl);
    const cache = await caches.open("university-directory-v2");
    const cached = await cache.match(cacheKey);
    if (cached) return cached;

    const db = createDb(c.env.DB);
    const rows = await db
      .select({
        id: universities.id,
        slug: universities.slug,
        name: universities.name,
        shortName: universities.shortName,
        logoUrl: universities.logoUrl,
        providers: universities.providers,
        status: universities.status,
      })
      .from(universities)
      .where(
        and(
          eq(universities.status, "active"),
          slug ? gt(universities.slug, slug) : undefined,
        ),
      )
      .orderBy(asc(universities.slug))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    const domains = page.length
      ? await db
          .select({
            universityId: universityDomains.universityId,
            domain: universityDomains.domain,
          })
          .from(universityDomains)
          .where(
            inArray(
              universityDomains.universityId,
              page.map((row) => row.id),
            ),
          )
          .orderBy(asc(universityDomains.domain))
      : [];
    const items = page.map(({ id, ...university }) => ({
      ...university,
      domains: domains
        .filter((row) => row.universityId === id)
        .map((row) => row.domain),
    }));
    const nextCursor =
      rows.length > limit ? encodeCursor(page[page.length - 1].slug) : null;
    const response = Response.json(
      { items, nextCursor },
      {
        headers: { "Cache-Control": cacheControl },
      },
    );
    c.executionCtx.waitUntil(
      cache.put(cacheKey, response.clone()).catch(() => {}),
    );
    return response;
  },
);

export default directory;

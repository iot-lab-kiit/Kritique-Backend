import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../db/client";
import { universities, universityDomains } from "../db/schema";
import {
  decodeCursor,
  invalidCursor,
  pageQuery,
  toPage,
} from "../lib/pagination";
import type { WorkerEnv } from "../middleware/error";
import { validate } from "../middleware/validate";

const directory = new Hono<WorkerEnv>();
const querySchema = z.strictObject(pageQuery);
const cursorKey = z.tuple([z.string().min(1)]);

const cacheControl = "public, max-age=300";
directory.get("/", validate("query", querySchema), async (c) => {
  const { limit = 20, cursor } = c.req.valid("query");
  const slug = cursor
    ? decodeCursor(cursor, "universities", cursorKey)?.[0]
    : undefined;
  if (cursor && !slug) return invalidCursor(c);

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

  const { items: page, nextCursor } = toPage(
    rows,
    limit,
    "universities",
    (row) => [row.slug],
  );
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
});

export default directory;

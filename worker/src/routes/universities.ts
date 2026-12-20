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
const CACHE_TTL_MS = 300_000;
// Cursors are client-controlled, so the number of keys is bounded.
const MAX_CACHED_PAGES = 500;
const directoryCache = new Map<string, { body: string; expires: number }>();

function directoryResponse(body: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": cacheControl,
    },
  });
}

directory.get("/", validate("query", querySchema), async (c) => {
  const { limit = 20, cursor } = c.req.valid("query");
  const slug = cursor
    ? decodeCursor(cursor, "universities", cursorKey)?.[0]
    : undefined;
  if (cursor && !slug) return invalidCursor(c);

  // The response is public: cache it per normalized query, never with request
  // headers or request IDs.
  const cacheKey = `${limit}:${cursor ?? ""}`;
  const cached = directoryCache.get(cacheKey);
  if (cached && cached.expires > Date.now())
    return directoryResponse(cached.body);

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
  const body = JSON.stringify({ items, nextCursor });
  if (directoryCache.size >= MAX_CACHED_PAGES) directoryCache.clear();
  directoryCache.set(cacheKey, { body, expires: Date.now() + CACHE_TTL_MS });
  return directoryResponse(body);
});

export default directory;

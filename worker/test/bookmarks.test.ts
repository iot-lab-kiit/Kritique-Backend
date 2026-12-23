import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  bookmarks,
  faculty,
  universities,
  universityDomains,
} from "../src/db/schema";
import { applyTestMigrations, env } from "./env";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const student = (name: string): TestUser => ({
  uid: `uid-${name}`,
  email: `${name}@kiit.ac.in`,
});
const reader = student("reader");
const other = student("other");

beforeAll(async () => {
  await applyTestMigrations();
  await db.insert(universities).values({
    id: "demo-beta",
    slug: "beta",
    name: "Beta University",
    shortName: "Beta",
    providers: ["google"],
  });
  await db
    .insert(universityDomains)
    .values({ domain: "beta.example", universityId: "demo-beta" });
  await db.insert(faculty).values([
    { id: "f-1", universityId: "kiit", name: "One" },
    { id: "f-2", universityId: "kiit", name: "Two" },
    { id: "f-3", universityId: "kiit", name: "Three" },
    { id: "f-beta", universityId: "demo-beta", name: "Beta" },
  ]);
  await call(reader, "put", "/v2/me");
  await call(other, "put", "/v2/me");
});

const item = "/v2/me/bookmarks/{facultyId}";
const path = (id: string) => ({ path: `/v2/me/bookmarks/${id}` });
const save = (user: TestUser, id: string) => call(user, "put", item, path(id));
const remove = (user: TestUser, id: string) =>
  call(user, "delete", item, path(id));
const list = (user: TestUser, query = "") =>
  call(user, "get", "/v2/me/bookmarks", {
    path: `/v2/me/bookmarks${query}`,
  });
const savedAt = (facultyId: string, createdAt: string) =>
  db
    .update(bookmarks)
    .set({ createdAt })
    .where(eq(bookmarks.facultyId, facultyId));

describe("bookmarks", () => {
  it("saves once and lists the most recent first, page by page", async () => {
    for (const [id, day] of [
      ["f-1", "01"],
      ["f-2", "02"],
      ["f-3", "03"],
    ]) {
      const saved = await save(reader, id);
      expect(saved.problems).toEqual([]);
      expect(saved.status).toBe(204);
      await savedAt(id, `2026-01-${day}T00:00:00.000Z`);
    }
    // Saving again neither duplicates nor reorders.
    expect((await save(reader, "f-1")).status).toBe(204);

    const first = await list(reader, "?limit=2");
    expect(first.problems).toEqual([]);
    expect(first.body).toMatchObject({
      items: [{ facultyId: "f-3" }, { facultyId: "f-2" }],
    });
    const { nextCursor } = first.body as { nextCursor: string };

    const second = await list(reader, `?limit=2&cursor=${nextCursor}`);
    expect(second.problems).toEqual([]);
    expect(second.body).toEqual({
      items: [{ facultyId: "f-1" }],
      nextCursor: null,
    });
  });

  it("removes a bookmark, and removing it again succeeds", async () => {
    const removed = await remove(reader, "f-2");
    expect(removed.problems).toEqual([]);
    expect(removed.status).toBe(204);
    expect((await remove(reader, "f-2")).status).toBe(204);
    expect((await list(reader)).body).toEqual({
      items: [{ facultyId: "f-3" }, { facultyId: "f-1" }],
      nextCursor: null,
    });
  });

  it("keeps each student's bookmarks private", async () => {
    expect((await list(other)).body).toEqual({ items: [], nextCursor: null });
    expect((await remove(other, "f-1")).status).toBe(204);
    expect((await list(reader)).body).toMatchObject({
      items: [{ facultyId: "f-3" }, { facultyId: "f-1" }],
    });
  });

  it("answers 404 for unknown faculty and other universities", async () => {
    for (const id of ["f-missing", "f-beta"]) {
      const res = await save(reader, id);
      expect(res.problems).toEqual([]);
      expect(res.status).toBe(404);
    }
  });

  it("handles a student with no account yet", async () => {
    const newcomer = student("newcomer");
    expect((await list(newcomer)).body).toEqual({
      items: [],
      nextCursor: null,
    });
    expect((await save(newcomer, "f-1")).status).toBe(404);
    expect((await remove(newcomer, "f-1")).status).toBe(204);
  });

  it("rejects a cursor it did not issue", async () => {
    const res = await list(reader, "?cursor=nonsense");
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(400);
  });
});

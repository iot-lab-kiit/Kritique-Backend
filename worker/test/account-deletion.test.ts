import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  blocks,
  bookmarks,
  faculty,
  replies,
  reviews,
  users,
  votes,
} from "../src/db/schema";
import { applyTestMigrations, env } from "./env";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const student = (name: string): TestUser => ({
  uid: `uid-${name}`,
  email: `${name}@kiit.ac.in`,
});
const leaver = student("leaver");
const stayer = student("stayer");
const ids: Record<string, string> = {};

const join = async (user: TestUser) => {
  const res = await call(user, "put", "/v2/me");
  return (res.body as { id: string }).id;
};
const remove = () => call(leaver, "delete", "/v2/me");
const review = async (id: string) =>
  (await db.select().from(reviews).where(eq(reviews.id, id)))[0];

beforeAll(async () => {
  await applyTestMigrations();
  ids.leaver = await join(leaver);
  ids.stayer = await join(stayer);
  await db.insert(faculty).values([
    { id: "f-1", universityId: "kiit", name: "One", avgRating: 4 },
    { id: "f-2", universityId: "kiit", name: "Two", avgRating: 2 },
  ]);
  const row = { universityId: "kiit", status: "published" as const };
  await db.insert(reviews).values([
    { ...row, id: "r-1", userId: ids.leaver, facultyId: "f-1", rating: 4 },
    { ...row, id: "r-2", userId: ids.leaver, facultyId: "f-2", rating: 2 },
    {
      ...row,
      id: "r-3",
      userId: ids.stayer,
      facultyId: "f-1",
      rating: 4,
      upvotes: 1,
      replyCount: 1,
    },
  ]);
  await db.insert(votes).values({
    universityId: "kiit",
    userId: ids.leaver,
    reviewId: "r-3",
    value: 1,
  });
  await db.insert(replies).values({
    ...row,
    id: "p-1",
    userId: ids.leaver,
    reviewId: "r-3",
    text: "Agreed",
  });
  await db
    .insert(bookmarks)
    .values({ universityId: "kiit", userId: ids.leaver, facultyId: "f-1" });
  await db.insert(blocks).values({
    universityId: "kiit",
    userId: ids.stayer,
    blockedUserId: ids.leaver,
  });
});

describe("account deletion", () => {
  it("deletes the account and succeeds again when repeated", async () => {
    const res = await remove();
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(204);
    expect((await remove()).status).toBe(204);
    expect((await call(leaver, "get", "/v2/me")).status).toBe(404);
  });

  it("keeps reviews under separate blank authors", async () => {
    const [first, second] = [await review("r-1"), await review("r-2")];
    expect(first).toMatchObject({ rating: 4, userId: "deleted-r-1" });
    expect(second).toMatchObject({ rating: 2, userId: "deleted-r-2" });

    const rows = await db.select().from(users);
    expect(JSON.stringify(rows)).not.toContain("leaver");
    expect(rows.find((user) => user.id === "deleted-r-1")).toMatchObject({
      anonName: "Deleted student",
      email: null,
      photoUrl: null,
    });
  });

  it("removes other content and corrects the counts", async () => {
    expect(await review("r-3")).toMatchObject({ upvotes: 0, replyCount: 0 });
    expect(await db.select().from(votes)).toEqual([]);
    expect(await db.select().from(replies)).toEqual([]);
    expect(await db.select().from(bookmarks)).toEqual([]);
  });

  it("keeps the reviews hidden from someone who had blocked them", async () => {
    const list = await call(stayer, "get", "/v2/reviews");
    expect(list.problems).toEqual([]);
    expect(list.body).toMatchObject({ items: [{ id: "r-3" }] });
    expect((list.body as { items: unknown[] }).items).toHaveLength(1);
  });

  it("lets the same student sign up again", async () => {
    expect(await join(leaver)).not.toBe(ids.leaver);
  });
});

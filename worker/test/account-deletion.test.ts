import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  blocks,
  bookmarks,
  devices,
  faculty,
  facultyReactions,
  feedback,
  replies,
  reports,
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
// Rating aggregates before the deletion; reviews stay, so these must not move.
const ratings = () =>
  db
    .select({
      id: faculty.id,
      totalRatings: faculty.totalRatings,
      avgRating: faculty.avgRating,
      bayesianRating: faculty.bayesianRating,
    })
    .from(faculty)
    .orderBy(faculty.id);
let ratingsBefore: Awaited<ReturnType<typeof ratings>>;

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
    {
      id: "f-1",
      universityId: "kiit",
      name: "One",
      totalRatings: 2,
      avgRating: 4,
      bayesianRating: 3.9,
      likes: 2,
    },
    {
      id: "f-2",
      universityId: "kiit",
      name: "Two",
      totalRatings: 1,
      avgRating: 2,
      bayesianRating: 2.5,
      dislikes: 1,
    },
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
  await db.insert(facultyReactions).values([
    {
      universityId: "kiit",
      userId: ids.leaver,
      facultyId: "f-1",
      type: "like",
    },
    {
      universityId: "kiit",
      userId: ids.stayer,
      facultyId: "f-1",
      type: "like",
    },
    {
      universityId: "kiit",
      userId: ids.leaver,
      facultyId: "f-2",
      type: "dislike",
    },
  ]);
  await db.insert(reports).values([
    {
      universityId: "kiit",
      id: "rep-1",
      reporterId: ids.leaver,
      targetType: "review",
      targetReviewId: "r-3",
      reason: "spam",
    },
    {
      universityId: "kiit",
      id: "rep-2",
      reporterId: ids.stayer,
      targetType: "user",
      targetUserId: ids.leaver,
      reason: "harassment",
    },
  ]);
  await db
    .insert(devices)
    .values({ token: "device-1", universityId: "kiit", userId: ids.leaver });
  await db.insert(feedback).values({
    universityId: "kiit",
    userId: ids.leaver,
    id: "fb-1",
    category: "bug",
    message: "My email is leaver@kiit.ac.in",
    appVersion: "3.0.0",
    device: "Pixel",
  });
  ratingsBefore = await ratings();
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
    expect(await db.select().from(reports)).toEqual([]);
    expect(await db.select().from(devices)).toEqual([]);
    expect(await db.select().from(feedback)).toEqual([]);
  });

  it("recomputes reactions and leaves rating aggregates unchanged", async () => {
    expect(await ratings()).toEqual(ratingsBefore);
    const counts = await db
      .select({
        id: faculty.id,
        likes: faculty.likes,
        dislikes: faculty.dislikes,
      })
      .from(faculty)
      .orderBy(faculty.id);
    expect(counts).toEqual([
      { id: "f-1", likes: 1, dislikes: 0 },
      { id: "f-2", likes: 0, dislikes: 0 },
    ]);
    expect(await db.select().from(facultyReactions)).toEqual([
      expect.objectContaining({ userId: ids.stayer, facultyId: "f-1" }),
    ]);
  });

  it("keeps the reviews hidden from someone who had blocked them", async () => {
    const list = await call(stayer, "get", "/v2/reviews");
    expect(list.problems).toEqual([]);
    expect(list.body).toMatchObject({ items: [{ id: "r-3" }] });
    expect((list.body as { items: unknown[] }).items).toHaveLength(1);
  });

  it("leaves the blank authors out of the blocked list", async () => {
    const stored = await db
      .select()
      .from(blocks)
      .where(eq(blocks.userId, ids.stayer));
    expect(stored.length).toBeGreaterThan(0);
    const list = await call(stayer, "get", "/v2/blocks");
    expect(list.problems).toEqual([]);
    expect(list.body).toEqual({ items: [], nextCursor: null });
  });

  it("lets the same student sign up again", async () => {
    expect(await join(leaver)).not.toBe(ids.leaver);
  });
});

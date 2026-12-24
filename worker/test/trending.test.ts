import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { faculty, reviews, users, votes } from "../src/db/schema";
import { recomputeTrending } from "../src/jobs/trending";
import { applyTestMigrations, env } from "./env";
import { call } from "./helpers";

const db = createDb(env.DB);
const reader = { uid: "uid-u0", email: "u0@kiit.ac.in" };
const USERS = Array.from({ length: 12 }, (_, i) => `u${i}`);
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

/** Adds one review per entry, that many days old, each by someone else. */
const addReviews = (facultyId: string, ages: number[]) =>
  db.insert(reviews).values(
    ages.map((age, i) => ({
      id: `${facultyId}-${i}`,
      universityId: "kiit",
      userId: USERS[i],
      facultyId,
      rating: 3,
      status: "published" as const,
      createdAt: daysAgo(age),
    })),
  );
const addVote = (userId: string, reviewId: string, age: number, value = 1) =>
  db.insert(votes).values({
    universityId: "kiit",
    userId,
    reviewId,
    value,
    createdAt: daysAgo(age),
  });
const scoreOf = async (id: string) =>
  (await db.select().from(faculty).where(eq(faculty.id, id)))[0].trendingScore;
const trending = async (query: Record<string, string> = {}) => {
  const res = await call(reader, "get", "/v2/faculty/search", {
    path: `/v2/faculty/search?${new URLSearchParams({ sort: "trending", ...query })}`,
  });
  expect(res.problems).toEqual([]);
  expect(res.status).toBe(200);
  const page = res.body as {
    items: { id: string }[];
    nextCursor: string | null;
  };
  return { ids: page.items.map(({ id }) => id), nextCursor: page.nextCursor };
};

beforeAll(async () => {
  await applyTestMigrations();
  await db.insert(users).values(
    USERS.map((id) => ({
      id,
      universityId: "kiit",
      firebaseUid: `uid-${id}`,
      name: id,
      anonName: id,
    })),
  );
});
beforeEach(async () => {
  await db.delete(reviews);
  await db.delete(faculty);
  await db.insert(faculty).values(
    ["a", "b", "c"].map((id) => ({
      id,
      universityId: "kiit",
      name: `Teacher ${id}`,
    })),
  );
});

describe("trending", () => {
  it("puts a recent burst above many old reviews", async () => {
    await addReviews(
      "a",
      USERS.map(() => 40),
    );
    await addReviews("b", [1, 2, 3]);
    await recomputeTrending(db);
    expect((await trending()).ids).toEqual(["b", "a", "c"]);
  });

  it("halves a review's weight every 7 days", async () => {
    await addReviews("a", [0]);
    await addReviews("b", [7]);
    await addReviews("c", [14]);
    await recomputeTrending(db);
    const newest = await scoreOf("a");
    expect((await scoreOf("b")) / newest).toBeCloseTo(0.5, 4);
    expect((await scoreOf("c")) / newest).toBeCloseTo(0.25, 4);
  });

  it("counts votes for less than reviews, and each voter once", async () => {
    await addReviews("a", [10, 10]);
    await addReviews("b", [10, 10]);
    await addVote("u5", "b-0", 10);
    await recomputeTrending(db);
    const vote = (await scoreOf("b")) - (await scoreOf("a"));
    expect(vote / ((await scoreOf("a")) / 2)).toBeCloseTo(0.2, 3);

    await addVote("u5", "b-1", 10, -1);
    await recomputeTrending(db);
    expect(((await scoreOf("b")) - (await scoreOf("a"))) / vote).toBeCloseTo(
      1,
      3,
    );
  });

  it("ignores hidden reviews and their votes", async () => {
    await addReviews("a", [1]);
    await addVote("u5", "a-0", 0);
    await db.update(reviews).set({ status: "hidden" });
    await recomputeTrending(db);
    expect(await scoreOf("a")).toBe(0);
  });

  it("changes only the teachers with new activity", async () => {
    await addReviews("a", [3]);
    await addReviews("b", [5]);
    expect(await recomputeTrending(db)).toBe(2);
    expect(await recomputeTrending(db)).toBe(0);
    await addVote("u5", "b-0", 0);
    expect(await recomputeTrending(db)).toBe(1);
    await db.delete(reviews).where(eq(reviews.facultyId, "a"));
    expect(await recomputeTrending(db)).toBe(1);
    expect(await scoreOf("a")).toBe(0);
  });

  it("pages without gaps, also after a recomputation, and with a search", async () => {
    await addReviews("a", [9]);
    await addReviews("b", [2]);
    await addReviews("c", [400]);
    await recomputeTrending(db);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await trending({ limit: "1", ...(cursor && { cursor }) });
      seen.push(...page.ids);
      cursor = page.nextCursor;
      await recomputeTrending(db);
    } while (cursor && seen.length < 10);
    expect(seen).toEqual(["b", "a", "c"]);
    expect((await trending({ q: "teacher" })).ids).toEqual(seen);
    expect((await trending({ q: "teachr" })).ids).toEqual(seen);
  });
});

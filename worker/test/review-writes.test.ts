import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  faculty,
  reviews,
  universities,
  universityDomains,
  users,
} from "../src/db/schema";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const student = (name: string): TestUser => ({
  uid: `uid-${name}`,
  email: `${name}@kiit.ac.in`,
});
const alice = student("alice");
const bob = student("bob");

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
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
    { id: "f-race", universityId: "kiit", name: "Race" },
    { id: "f-big", universityId: "kiit", name: "Big" },
    { id: "f-small", universityId: "kiit", name: "Small" },
    { id: "f-beta", universityId: "demo-beta", name: "Beta" },
  ]);
  for (const user of [alice, bob]) await call(user, "put", "/v2/me");
});

const create = (user: TestUser, body: unknown) =>
  call(user, "post", "/v2/reviews", { body });
const remove = (user: TestUser, id: string) =>
  call(user, "delete", "/v2/reviews/{reviewId}", {
    path: `/v2/reviews/${id}`,
  });
const facultyRow = async (id: string) =>
  (await db.select().from(faculty).where(eq(faculty.id, id)))[0];

describe("createReview", () => {
  it("creates a published review and updates the aggregates", async () => {
    const res = await create(alice, {
      facultyId: "f-1",
      rating: 4,
      feedback: "Clear explanations.",
      criteria: { teaching: 5, grading: 3 },
      course: "Algebra",
    });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      facultyId: "f-1",
      rating: 4,
      feedback: "Clear explanations.",
      criteria: { teaching: 5, grading: 3 },
      course: "Algebra",
      status: "published",
      isMine: true,
      myVote: 0,
    });

    await create(bob, { facultyId: "f-1", rating: 3, feedback: "Okay." });
    const row = await facultyRow("f-1");
    expect(row).toMatchObject({
      totalRatings: 2,
      avgRating: 3.5,
      teachingSum: 5,
      teachingCount: 1,
      gradingSum: 3,
      gradingCount: 1,
      attendanceCount: 0,
    });
    expect(row.bayesianRating).toBeGreaterThan(0);

    const detail = await call(alice, "get", "/v2/faculty/{facultyId}", {
      path: "/v2/faculty/f-1",
    });
    expect(detail.body).toMatchObject({
      avgRating: 3.5,
      totalRatings: 2,
      criteriaAverages: { teaching: 5, grading: 3 },
    });
  });

  it("answers 409 for a second review of the same faculty", async () => {
    const res = await create(alice, {
      facultyId: "f-1",
      rating: 1,
      feedback: "Again.",
    });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: "ALREADY_REVIEWED" } });
    expect((await facultyRow("f-1")).totalRatings).toBe(2);
  });

  it("rejects severe language and stores nothing", async () => {
    const res = await create(alice, {
      facultyId: "f-2",
      rating: 1,
      feedback: "what a retard",
    });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      error: {
        code: "CONTENT_REJECTED",
        fields: { feedback: "PROHIBITED_LANGUAGE" },
      },
    });
    expect((await facultyRow("f-2")).totalRatings).toBe(0);
  });

  it("masks other profanity for everyone but the author", async () => {
    const res = await create(alice, {
      facultyId: "f-2",
      rating: 2,
      feedback: "biatch of an exam",
    });
    expect(res.body).toMatchObject({ feedback: "biatch of an exam" });
    const seen = await call(bob, "get", "/v2/faculty/{facultyId}/reviews", {
      path: "/v2/faculty/f-2/reviews",
    });
    expect(seen.body).toMatchObject({
      items: [{ feedback: "b***** of an exam", isMine: false }],
    });
  });

  it.each([
    [
      { facultyId: "f-2", rating: 6, feedback: "x" },
      { rating: "OUT_OF_RANGE" },
    ],
    [{ facultyId: "f-2", rating: 3 }, { feedback: "REQUIRED" }],
    [
      { facultyId: "f-2", rating: 3, feedback: "   " },
      { feedback: "TOO_SHORT" },
    ],
    [
      { facultyId: "f-2", rating: 3, feedback: "x", criteria: {} },
      { criteria: "INVALID" },
    ],
    [
      {
        facultyId: "f-2",
        rating: 3,
        feedback: "x",
        criteria: { teaching: 2.5 },
      },
      { "criteria.teaching": "INVALID" },
    ],
    [
      { facultyId: "f-2", rating: 3, feedback: "x", userId: "someone" },
      { userId: "UNKNOWN_FIELD" },
    ],
  ])("validates %j", async (body, fields) => {
    const res = await create(bob, body);
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { fields } });
  });

  it("answers 404 for faculty in another university, or before PUT /v2/me", async () => {
    const other = await create(bob, {
      facultyId: "f-beta",
      rating: 3,
      feedback: "x",
    });
    expect(other.status).toBe(404);
    const unprovisioned = await create(student("nobody"), {
      facultyId: "f-2",
      rating: 3,
      feedback: "x",
    });
    expect(unprovisioned.problems).toEqual([]);
    expect(unprovisioned.status).toBe(404);
  });

  it("keeps aggregates exact under concurrent posts", async () => {
    const ratings = [1, 2, 3, 4, 5, 5, 4, 3];
    const raters = ratings.map((_, i) => student(`racer${i}`));
    await Promise.all(raters.map((user) => call(user, "put", "/v2/me")));
    const results = await Promise.all(
      raters.map((user, i) =>
        create(user, {
          facultyId: "f-race",
          rating: ratings[i],
          feedback: "x",
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(ratings.map(() => 201));
    expect(await facultyRow("f-race")).toMatchObject({
      totalRatings: 8,
      avgRating: 3.38,
    });
  });

  it("ranks many good ratings above one perfect rating by Bayesian score", async () => {
    const many = Array.from({ length: 10 }, (_, i) => student(`many${i}`));
    await Promise.all(many.map((user) => call(user, "put", "/v2/me")));
    for (const user of many) {
      await create(user, { facultyId: "f-big", rating: 4.8, feedback: "x" });
    }
    await create(student("many0"), {
      facultyId: "f-small",
      rating: 5,
      feedback: "x",
    });
    const big = await facultyRow("f-big");
    const small = await facultyRow("f-small");
    expect(small.avgRating).toBeGreaterThan(big.avgRating);
    expect(big.bayesianRating).toBeGreaterThan(small.bayesianRating);
  });
});

describe("deleteReview", () => {
  it("lets only the author delete, and updates the aggregates", async () => {
    const carol = student("carol");
    await call(carol, "put", "/v2/me");
    const created = await create(carol, {
      facultyId: "f-2",
      rating: 5,
      feedback: "Great.",
    });
    const { id } = created.body as { id: string };
    expect((await facultyRow("f-2")).totalRatings).toBe(2);

    const byOther = await remove(bob, id);
    expect(byOther.problems).toEqual([]);
    expect(byOther.status).toBe(403);

    const own = await remove(carol, id);
    expect(own.problems).toEqual([]);
    expect(own.status).toBe(204);
    expect((await facultyRow("f-2")).totalRatings).toBe(1);

    const again = await remove(carol, id);
    expect(again.status).toBe(404);
  });

  it("hides others' unpublished reviews behind 404", async () => {
    const [bobRow] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.firebaseUid, bob.uid));
    await db.insert(reviews).values({
      id: "r-pending",
      universityId: "kiit",
      userId: bobRow.id,
      facultyId: "f-race",
      rating: 3,
      status: "pending",
    });
    const res = await remove(alice, "r-pending");
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(404);
  });
});

describe("updateReview", () => {
  const edit = (user: TestUser, id: string, body: unknown) =>
    call(user, "patch", "/v2/reviews/{reviewId}", {
      path: `/v2/reviews/${id}`,
      body,
    });

  it("edits in place, keeps omitted fields, and updates the aggregates", async () => {
    const dave = student("dave");
    await call(dave, "put", "/v2/me");
    await db
      .insert(faculty)
      .values({ id: "f-edit", universityId: "kiit", name: "Edit" });
    const created = await create(dave, {
      facultyId: "f-edit",
      rating: 2,
      feedback: "Hard grader.",
      criteria: { grading: 1, teaching: 4 },
      course: "Physics",
    });
    const { id, createdAt } = created.body as { id: string; createdAt: string };

    const res = await edit(dave, id, { rating: 5, criteria: { grading: 5 } });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id,
      createdAt,
      rating: 5,
      feedback: "Hard grader.",
      criteria: { grading: 5, teaching: 4 },
      course: "Physics",
      isMine: true,
    });
    expect(await facultyRow("f-edit")).toMatchObject({
      totalRatings: 1,
      avgRating: 5,
      gradingSum: 5,
      teachingSum: 4,
    });
  });

  it("re-checks edited feedback", async () => {
    const [own] = await db
      .select({ id: reviews.id })
      .from(reviews)
      .innerJoin(users, eq(users.id, reviews.userId))
      .where(eq(users.firebaseUid, alice.uid))
      .limit(1);

    const rejected = await edit(alice, own.id, { feedback: "r a p e" });
    expect(rejected.problems).toEqual([]);
    expect(rejected.status).toBe(422);

    await edit(alice, own.id, { feedback: "biatch of a course" });
    const [masked] = await db
      .select()
      .from(reviews)
      .where(eq(reviews.id, own.id));
    expect(masked.maskedFeedback).toBe("b***** of a course");

    await edit(alice, own.id, { feedback: "Fine now." });
    const [clean] = await db
      .select()
      .from(reviews)
      .where(eq(reviews.id, own.id));
    expect(clean).toMatchObject({
      feedback: "Fine now.",
      maskedFeedback: null,
    });
  });

  it("refuses other users and empty edits", async () => {
    const [own] = await db
      .select({ id: reviews.id })
      .from(reviews)
      .innerJoin(users, eq(users.id, reviews.userId))
      .where(eq(users.firebaseUid, alice.uid))
      .limit(1);

    const byOther = await edit(bob, own.id, { rating: 1 });
    expect(byOther.problems).toEqual([]);
    expect(byOther.status).toBe(403);

    const empty = await edit(alice, own.id, {});
    expect(empty.problems).toEqual([]);
    expect(empty.status).toBe(400);

    const missing = await edit(alice, "no-such-review", { rating: 1 });
    expect(missing.status).toBe(404);
  });
});

describe("criteria, course and semester (#52)", () => {
  it.each([
    [{ criteria: { teaching: 0 } }, { "criteria.teaching": "OUT_OF_RANGE" }],
    [{ criteria: { teaching: 6 } }, { "criteria.teaching": "OUT_OF_RANGE" }],
    [{ criteria: { behaviour: 3 } }, { "criteria.behaviour": "UNKNOWN_FIELD" }],
    [{ course: "" }, { course: "TOO_SHORT" }],
    [{ course: "x".repeat(101) }, { course: "TOO_LONG" }],
    [{ semester: 5 }, { semester: "INVALID" }],
  ])("rejects %j", async (extra, fields) => {
    const res = await create(bob, {
      facultyId: "f-2",
      rating: 3,
      feedback: "x",
      ...extra,
    });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { fields } });
  });

  it("renders migrated reviews that have only legacy ratings", async () => {
    const [bobRow] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.firebaseUid, bob.uid));
    await db.insert(faculty).values({
      id: "f-legacy",
      universityId: "kiit",
      name: "Legacy",
    });
    await db.insert(reviews).values({
      id: "r-legacy",
      universityId: "kiit",
      userId: bobRow.id,
      facultyId: "f-legacy",
      rating: 3.5,
      feedback: "From v1.",
      legacyTeachingRating: 4,
      legacyBehaviourRating: 3,
      legacyMarksRating: 3.5,
      status: "published",
    });
    const res = await call(alice, "get", "/v2/faculty/{facultyId}/reviews", {
      path: "/v2/faculty/f-legacy/reviews",
    });
    expect(res.problems).toEqual([]);
    const [review] = (res.body as { items: Record<string, unknown>[] }).items;
    expect(review).toMatchObject({ id: "r-legacy", rating: 3.5 });
    expect(review).not.toHaveProperty("criteria");
    expect(review).not.toHaveProperty("course");
  });
});

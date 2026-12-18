import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  faculty,
  replies,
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
const author = student("author");
const reporters = Array.from({ length: 4 }, (_, i) => student(`rep${i}`));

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
  await db.insert(users).values([
    {
      id: "user-author",
      universityId: "kiit",
      firebaseUid: author.uid,
      name: "Author",
      anonName: "Anon Author",
    },
    {
      id: "user-beta",
      universityId: "demo-beta",
      firebaseUid: "uid-beta",
      name: "Beta",
      anonName: "Anon Beta",
    },
  ]);
  await db.insert(faculty).values(
    ["a", "b", "c", "d"].map((id) => ({
      id: `f-${id}`,
      universityId: "kiit",
      name: id,
    })),
  );
  await db.insert(reviews).values(
    ["a", "b", "c", "d"].map((id) => ({
      id: `r-${id}`,
      universityId: "kiit",
      userId: "user-author",
      facultyId: `f-${id}`,
      rating: 4,
      status: "published" as const,
    })),
  );
  await db.update(faculty).set({ totalRatings: 1, avgRating: 4 });
  await db.update(reviews).set({ replyCount: 1 }).where(eq(reviews.id, "r-d"));
  await db.insert(replies).values({
    id: "reply-1",
    universityId: "kiit",
    reviewId: "r-d",
    userId: "user-author",
    text: "A reply.",
    status: "published",
  });
  for (const user of reporters) await call(user, "put", "/v2/me");
});

const report = (
  user: TestUser,
  body: Record<string, unknown>,
  threshold?: string,
) =>
  call(user, "post", "/v2/reports", {
    body: { reason: "spam", ...body },
    ...(threshold && { env: { REPORT_HIDE_THRESHOLD: threshold } }),
  });
const status = async (id: string) =>
  (await db.select().from(reviews).where(eq(reviews.id, id)))[0].status;

describe("createReport", () => {
  it("accepts one report per user per target", async () => {
    const first = await report(reporters[0], {
      targetType: "review",
      targetId: "r-a",
      reason: "harassment",
      note: "Names a student.",
    });
    expect(first.problems).toEqual([]);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ id: expect.any(String) });

    const again = await report(reporters[0], {
      targetType: "review",
      targetId: "r-a",
    });
    expect(again.problems).toEqual([]);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: { code: "ALREADY_REPORTED" } });

    const user = await report(reporters[0], {
      targetType: "user",
      targetId: "user-author",
    });
    expect(user.status).toBe(201);
  });

  it("refuses self-reports, unknown targets and other universities", async () => {
    const self = await report(author, {
      targetType: "review",
      targetId: "r-a",
    });
    expect(self.problems).toEqual([]);
    expect(self.status).toBe(403);
    for (const body of [
      { targetType: "review", targetId: "no-such-review" },
      { targetType: "reply", targetId: "no-such-reply" },
      { targetType: "user", targetId: "user-beta" },
    ]) {
      const res = await report(reporters[1], body);
      expect(res.problems).toEqual([]);
      expect(res.status).toBe(404);
    }
    const bad = await report(reporters[1], {
      targetType: "review",
      targetId: "r-a",
      reason: "boring",
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({
      error: { fields: { reason: "INVALID" } },
    });
  });

  it("hides a review at the configured threshold and updates aggregates", async () => {
    await report(reporters[0], { targetType: "review", targetId: "r-b" }, "2");
    expect(await status("r-b")).toBe("published");
    await report(reporters[1], { targetType: "review", targetId: "r-b" }, "2");
    expect(await status("r-b")).toBe("hidden");
    const [row] = await db.select().from(faculty).where(eq(faculty.id, "f-b"));
    expect(row).toMatchObject({ totalRatings: 0, avgRating: 0 });
    const list = await call(reporters[2], "get", "/v2/reviews");
    expect(
      (list.body as { items: { id: string }[] }).items.map((r) => r.id),
    ).not.toContain("r-b");
  });

  it("uses the default threshold when the setting is invalid", async () => {
    for (const user of reporters.slice(0, 3)) {
      await report(user, { targetType: "review", targetId: "r-c" }, "zero");
    }
    expect(await status("r-c")).toBe("published");
  });

  it("hides a reply at the threshold and updates the reply count", async () => {
    await report(
      reporters[0],
      { targetType: "reply", targetId: "reply-1" },
      "2",
    );
    await report(
      reporters[1],
      { targetType: "reply", targetId: "reply-1" },
      "2",
    );
    const [reply] = await db
      .select()
      .from(replies)
      .where(eq(replies.id, "reply-1"));
    expect(reply.status).toBe("hidden");
    const [review] = await db
      .select()
      .from(reviews)
      .where(eq(reviews.id, "r-d"));
    expect(review.replyCount).toBe(0);
  });
});

import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../src/db/client";
import { faculty, replies, reviews, users, votes } from "../src/db/schema";
import { moderateNext } from "../src/jobs/moderation";
import { badgeProgress, recomputeKarma, toAuthor } from "../src/lib/reputation";
import { applyTestMigrations, env } from "./env";
import { call, stars, type TestUser } from "./helpers";

const db = createDb(env.DB);
const AUTHORS = ["a0", "a1", "a2"];
const VOTERS = Array.from({ length: 14 }, (_, i) => `v${i}`);
const FACULTY = ["f-0", "f-1", "f-2", "f-3"];
const as = (id: string): TestUser => ({
  uid: `uid-${id}`,
  email: `${id}@kiit.ac.in`,
});

const karmaOf = async (id: string) =>
  (await db.select().from(users).where(eq(users.id, id)))[0]?.karma;
const vote = (voter: string, reviewId: string, value: 1 | -1 | 0) =>
  call(as(voter), value ? "put" : "delete", "/v2/reviews/{reviewId}/vote", {
    path: `/v2/reviews/${reviewId}/vote`,
    ...(value && { body: { value } }),
  });
const addReview = (author: string, f: string) =>
  db.insert(reviews).values({
    id: `${author}-${f}`,
    universityId: "kiit",
    userId: author,
    facultyId: f,
    rating: 4,
    status: "published",
  });
/** Moves all votes so far to an earlier day. */
const daysAgo = (day: number) =>
  db.update(votes).set({ createdAt: `2026-01-0${day}T10:00:00.000Z` });

beforeAll(async () => {
  await applyTestMigrations();
  await db
    .insert(faculty)
    .values(FACULTY.map((id) => ({ id, universityId: "kiit", name: id })));
});
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await db.delete(reviews);
  await db.delete(users);
  await db.insert(users).values(
    [...AUTHORS, ...VOTERS].map((id) => ({
      id,
      universityId: "kiit",
      firebaseUid: `uid-${id}`,
      name: `Real ${id}`,
      anonName: `Anon ${id}`,
      termsVersion: "1",
    })),
  );
});

const noCounts = {
  reviewer: 0,
  helpful: 0,
  supporter: 0,
  pioneer: 0,
  detailed: 0,
  regular: 0,
  favourite: 0,
  conversation: 0,
  guide: 0,
};

describe("badges", () => {
  const mine = async (id: string) => {
    const me = await call(as(id), "get", "/v2/me");
    expect(me.problems).toEqual([]);
    const { badges } = me.body as {
      badges: { type: string; level: number; count: number; next: number }[];
    };
    return Object.fromEntries(badges.map(({ type, ...rest }) => [type, rest]));
  };
  const reply = (who: string, reviewId: string) =>
    call(as(who), "post", "/v2/reviews/{reviewId}/replies", {
      path: `/v2/reviews/${reviewId}/replies`,
      body: { text: "thanks" },
    });

  it("have three levels and show what the next one needs", () => {
    const helpful = (count: number) =>
      badgeProgress({ ...noCounts, helpful: count })[1];
    const steps = [0, 4, 5, 24, 25, 99, 100].map(helpful);
    expect(steps.map(({ level }) => level)).toEqual([0, 0, 1, 1, 2, 2, 3]);
    expect(steps.map(({ next }) => next)).toEqual([
      5,
      5,
      25,
      25,
      100,
      100,
      null,
    ]);
  });

  it("are shown on reviews and replies, with counts only for their owner", async () => {
    await addReview("a0", "f-0");
    for (const voter of VOTERS.slice(0, 5)) await vote(voter, "a0-f-0", 1);
    const badges = [
      { type: "helpful", level: 1 },
      { type: "pioneer", level: 1 },
      { type: "favourite", level: 1 },
    ];
    const author = { id: "a0", anonName: "Anon a0", badges };

    const list = await call(as("v0"), "get", "/v2/reviews");
    const replied = await reply("a0", "a0-f-0");
    const replies = await call(
      as("v0"),
      "get",
      "/v2/reviews/{reviewId}/replies",
      { path: "/v2/reviews/a0-f-0/replies" },
    );
    const edited = await call(as("a0"), "patch", "/v2/reviews/{reviewId}", {
      path: "/v2/reviews/a0-f-0",
      body: { course: "Algebra" },
    });
    for (const { problems } of [list, replied, replies, edited]) {
      expect(problems).toEqual([]);
    }
    type Item = { author: object };
    expect([
      (list.body as { items: Item[] }).items[0].author,
      (replies.body as { items: Item[] }).items[0].author,
      (replied.body as Item).author,
      (edited.body as Item).author,
    ]).toEqual([author, author, author, author]);

    expect(await mine("a0")).toMatchObject({
      reviewer: { level: 0, count: 1, next: 3 },
      helpful: { level: 1, count: 5, next: 25 },
      supporter: { level: 0, count: 0, next: 5 },
      pioneer: { level: 1, count: 1, next: 5 },
    });
    await vote("v0", "a0-f-0", 0);
    expect((await mine("a0")).helpful).toMatchObject({ level: 0, count: 4 });
  });

  it("count published reviews, including one just written", async () => {
    await addReview("a0", "f-0");
    await addReview("a0", "f-1");
    const res = await call(as("a0"), "post", "/v2/reviews", {
      body: { facultyId: "f-2", criteria: stars(4), feedback: "good" },
    });
    expect(res.body).toMatchObject({
      author: { badges: [{ type: "reviewer", level: 1 }, { type: "pioneer" }] },
    });
    await db
      .update(reviews)
      .set({ status: "hidden" })
      .where(eq(reviews.id, "a0-f-0"));
    expect((await mine("a0")).reviewer).toMatchObject({ level: 0, count: 2 });
  });

  it("count each of other students' reviews replied to once", async () => {
    for (const id of ["a0-f-0", "a0-f-1", "a1-f-0"]) {
      const [author, f] = [id.slice(0, 2), id.slice(3)];
      await addReview(author, f);
    }
    await reply("a1", "a0-f-0");
    await reply("a1", "a0-f-0");
    await reply("a1", "a0-f-1");
    await reply("a1", "a1-f-0");
    expect((await mine("a1")).supporter.count).toBe(2);
    await db.update(replies).set({ status: "hidden" });
    expect((await mine("a1")).supporter.count).toBe(0);
  });

  it("give the first reviewer of a teacher the pioneer badge", async () => {
    await addReview("a0", "f-0");
    await addReview("a1", "f-0");
    const at = (id: string, createdAt: string) =>
      db.update(reviews).set({ createdAt }).where(eq(reviews.id, id));
    await at("a0-f-0", "2026-01-02T00:00:00.000Z");
    await at("a1-f-0", "2026-01-01T00:00:00.000Z");
    expect((await mine("a0")).pioneer.count).toBe(0);
    expect((await mine("a1")).pioneer.count).toBe(1);
  });

  it("put the highest level first", () => {
    const counts = { ...noCounts, reviewer: 3, pioneer: 10, guide: 10 };
    expect(toAuthor("x", { anonName: "X", ...counts }).badges).toEqual([
      { type: "pioneer", level: 3 },
      { type: "guide", level: 2 },
      { type: "reviewer", level: 1 },
    ]);
  });

  it("count long reviews, named courses and months", async () => {
    for (const f of FACULTY) await addReview("a0", f);
    const set = (f: string, values: Partial<typeof reviews.$inferInsert>) =>
      db
        .update(reviews)
        .set(values)
        .where(eq(reviews.id, `a0-${f}`));
    await set("f-0", {
      feedback: "x".repeat(150),
      course: "Algebra",
      createdAt: "2026-01-31T23:59:59.000Z",
    });
    await set("f-1", {
      feedback: `${"x".repeat(149)}   `,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await set("f-2", {
      feedback: "x".repeat(300),
      course: "Physics",
      createdAt: "2026-02-01T00:00:00.000Z",
    });
    await set("f-3", {
      feedback: "x".repeat(300),
      course: "Hidden",
      createdAt: "2026-03-01T00:00:00.000Z",
      status: "hidden",
    });
    expect(await mine("a0")).toMatchObject({
      detailed: { count: 2 },
      guide: { count: 2 },
      regular: { count: 2 },
    });
  });

  it("count the best review's votes and the different repliers", async () => {
    await addReview("a0", "f-0");
    await addReview("a0", "f-1");
    expect((await mine("a0")).favourite.count).toBe(0);
    await vote("v0", "a0-f-0", -1);
    await vote("v0", "a0-f-1", -1);
    expect((await mine("a0")).favourite.count).toBe(0);
    for (const voter of VOTERS.slice(1, 5)) await vote(voter, "a0-f-1", 1);
    expect((await mine("a0")).favourite.count).toBe(3);

    await reply("v0", "a0-f-0");
    await reply("v0", "a0-f-1");
    await reply("v1", "a0-f-1");
    await reply("a0", "a0-f-1");
    expect((await mine("a0")).conversation.count).toBe(2);
  });

  it("aren't given to deleted students", async () => {
    await addReview("a0", "f-0");
    await call(as("a0"), "delete", "/v2/me");
    const list = await call(as("v0"), "get", "/v2/reviews");
    expect(list.body).toMatchObject({
      items: [{ author: { anonName: "Deleted student", badges: [] } }],
    });
  });
});

describe("caps", () => {
  it("counts one voter once a day, however many reviews they vote on", async () => {
    for (const f of FACULTY) await addReview("a0", f);
    for (const f of FACULTY) await vote("v0", `a0-${f}`, 1);
    expect(await karmaOf("a0")).toBe(1);
  });

  it("counts at most 10 a day, and again the next day", async () => {
    await addReview("a0", "f-0");
    await addReview("a0", "f-1");
    for (const voter of VOTERS) await vote(voter, "a0-f-0", 1);
    expect(await karmaOf("a0")).toBe(10);
    await daysAgo(1);
    for (const voter of VOTERS.slice(0, 3)) await vote(voter, "a0-f-1", 1);
    expect(await karmaOf("a0")).toBe(13);
  });

  it("never goes below 0, but downvotes still cancel upvotes", async () => {
    await addReview("a0", "f-0");
    await addReview("a0", "f-1");
    for (const voter of VOTERS) await vote(voter, "a0-f-0", -1);
    expect(await karmaOf("a0")).toBe(0);
    await daysAgo(1);
    for (const voter of VOTERS.slice(0, 12)) await vote(voter, "a0-f-1", 1);
    expect(await karmaOf("a0")).toBe(0);
  });
});

describe("recomputation", () => {
  it("corrects wrong karma, and leaves deleted students without any", async () => {
    await addReview("a0", "f-0");
    for (const voter of VOTERS.slice(0, 6)) await vote(voter, "a0-f-0", 1);
    await db.update(users).set({ karma: 77 });
    expect(await recomputeKarma(db)).toBe(AUTHORS.length + VOTERS.length);
    expect(await karmaOf("a0")).toBe(6);

    await call(as("a0"), "delete", "/v2/me");
    await vote("v7", "a0-f-0", 1);
    expect(await recomputeKarma(db)).toBe(0);
    expect(await karmaOf("deleted-a0-f-0")).toBe(0);
  });

  // The same rules, written separately from the SQL.
  async function expected(author: string) {
    const mine = (await db.select().from(reviews)).filter(
      (r) => r.userId === author && r.status === "published",
    );
    const days = new Map<string, Map<string, number>>();
    for (const v of await db.select().from(votes)) {
      if (!mine.some((r) => r.id === v.reviewId)) continue;
      const day = days.get(v.createdAt.slice(0, 10)) ?? new Map();
      days.set(v.createdAt.slice(0, 10), day);
      day.set(v.userId, (day.get(v.userId) ?? 0) + v.value);
    }
    let total = 0;
    for (const day of days.values()) {
      let sum = 0;
      for (const points of day.values()) sum += Math.sign(points);
      total += Math.max(-10, Math.min(10, sum));
    }
    return Math.max(0, total);
  }

  it.each([1, 2, 3])(
    "matches the live updates (random run %i)",
    async (run) => {
      let seed = run * 7919;
      const random = (n: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % n;
      };
      const pick = <T>(items: T[]) => items[random(items.length)];
      const agree = async () => {
        expect(await recomputeKarma(db)).toBe(0);
        for (const author of AUTHORS) {
          const karma = await karmaOf(author);
          if (karma !== undefined) expect(karma).toBe(await expected(author));
        }
      };
      for (const author of AUTHORS) {
        for (const f of FACULTY) {
          await call(as(author), "post", "/v2/reviews", {
            body: { facultyId: f, criteria: stars(4), feedback: "good" },
          });
        }
      }
      const ids = async () =>
        (await db.select().from(reviews)).map((r) => r.id);

      for (let day = 1; day <= 4; day++) {
        const current = await ids();
        for (let i = 0; i < 45; i++) {
          const value = pick([1, 1, 1, 1, -1, 0] as const as (1 | -1 | 0)[]);
          await vote(pick(VOTERS), pick(current), value);
        }
        await agree();
        // One way for votes to stop counting per day.
        if (day === 1) {
          const [review] = await db.select().from(reviews);
          const deleted = await call(
            as(review.userId),
            "delete",
            "/v2/reviews/{reviewId}",
            { path: `/v2/reviews/${review.id}` },
          );
          expect(deleted.status).toBe(204);
        } else if (day === 2) {
          const flag = { decision: "flag", category: "abuse" } as const;
          for (let i = 0; i < 3; i++) await moderateNext(db, async () => flag);
        } else if (day === 3) {
          const target = (await db.select().from(reviews)).find(
            (r) => r.status === "published",
          );
          for (const voter of VOTERS.slice(0, 5)) {
            await call(as(voter), "post", "/v2/reports", {
              body: {
                targetType: "review",
                targetId: target?.id,
                reason: "spam",
              },
              env: { REPORT_HIDE_THRESHOLD: "3" },
            });
          }
          const [hidden] = await db
            .select()
            .from(reviews)
            .where(eq(reviews.id, target?.id ?? ""));
          expect(hidden.status).toBe("hidden");
        } else {
          await call(as(pick(VOTERS)), "delete", "/v2/me");
          await call(as(AUTHORS[2]), "delete", "/v2/me");
        }
        await agree();
        // Today's votes become an earlier day's, which changes no total.
        const today = new Date().toISOString().slice(0, 10);
        for (const v of await db.select().from(votes)) {
          if (!v.createdAt.startsWith(today)) continue;
          await db
            .update(votes)
            .set({ createdAt: `2026-01-0${day}T10:00:00.000Z` })
            .where(eq(votes.reviewId, v.reviewId));
        }
        await recomputeKarma(db);
      }
    },
  );
});

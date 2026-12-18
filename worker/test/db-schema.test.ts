import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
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
  universities,
  universityDomains,
  users,
  votes,
} from "../src/db/schema";
import { insertReview } from "../src/routes/reviews";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

const db = createDb(env.DB);
const primaryUniversity = "demo-kiit";
const otherUniversity = "demo-other";
const facultyId = "507f1f77bcf86cd799439011";
const userId = "507f1f77bcf86cd799439012";
const reviewerId = "507f1f77bcf86cd799439013";
const reviewId = "507f1f77bcf86cd799439014";
const otherFaculty = "demo-other-faculty";
const otherUser = "demo-other-user";

const firstReview = {
  id: reviewId,
  universityId: primaryUniversity,
  userId,
  facultyId,
  rating: 4.5,
  status: "published" as const,
};

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

  await db.insert(universities).values([
    {
      id: primaryUniversity,
      slug: "demo",
      name: "Demo University",
      shortName: "Demo",
      providers: ["google"],
    },
    {
      id: otherUniversity,
      slug: "other",
      name: "Other University",
      shortName: "Other",
      providers: ["microsoft"],
    },
  ]);
  await db.insert(universityDomains).values({
    universityId: primaryUniversity,
    domain: "university.example",
  });
  await db.insert(users).values([
    {
      id: userId,
      universityId: primaryUniversity,
      firebaseUid: "demo-firebase-user",
      name: "Student",
      anonName: "Finch",
    },
    {
      id: reviewerId,
      universityId: primaryUniversity,
      firebaseUid: "demo-firebase-reviewer",
      name: "Reviewer",
      anonName: "Sparrow",
    },
    {
      id: otherUser,
      universityId: otherUniversity,
      firebaseUid: "demo-firebase-other",
      name: "Other",
      anonName: "Owl",
    },
  ]);
  await db.insert(faculty).values([
    { id: facultyId, universityId: primaryUniversity, name: "Demo Faculty" },
    { id: otherFaculty, universityId: otherUniversity, name: "Other Faculty" },
  ]);
  await db.insert(reviews).values(firstReview);
});

describe("D1 schema", () => {
  it("creates all application tables and preserves seeded legacy IDs on migration rerun", async () => {
    const tables = await db.all<{ name: string }>(
      sql`select name from sqlite_master where type = 'table'`,
    );
    expect(tables.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "universities",
        "university_domains",
        "users",
        "faculty",
        "reviews",
        "votes",
        "replies",
        "reports",
        "blocks",
        "devices",
        "feedback",
        "bookmarks",
        "faculty_reactions",
      ]),
    );

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const [review] = await db
      .select()
      .from(reviews)
      .where(eq(reviews.id, reviewId));
    expect(review).toMatchObject(firstReview);
    expect(review.createdAt).toMatch(/Z$/);
    expect(review.teaching).toBeNull();
    const health = await db.all(sql`pragma foreign_key_check`);
    expect(health).toEqual([]);
  });

  it("selects a faculty's cursor-ordered reviews using the intended index", async () => {
    const plan = await db.all<{ detail: string }>(sql`
      explain query plan
      select * from reviews
      where university_id = ${primaryUniversity} and faculty_id = ${facultyId}
      order by created_at desc, id desc
      limit 20
    `);
    expect(plan.map(({ detail }) => detail).join("\n")).toMatch(
      /SEARCH reviews USING INDEX reviews_faculty_created_idx/i,
    );
    expect(plan.map(({ detail }) => detail).join("\n")).not.toContain(
      "TEMP B-TREE",
    );
  });

  it("maps duplicate reviews to HTTP 409, preserving the existing row", async () => {
    const app = new Hono();
    app.post("/", async (c) => {
      const result = await insertReview(db, {
        ...firstReview,
        id: "demo-duplicate-review",
        rating: 1,
      });
      return result.status === 409
        ? c.json(
            { error: { ...result.error, requestId: "demo-request" } },
            result.status,
          )
        : c.json(result.review, result.status);
    });
    const response = await app.request("/", { method: "POST" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "ALREADY_REVIEWED", requestId: "demo-request" },
    });
    const [existing] = await db
      .select()
      .from(reviews)
      .where(eq(reviews.id, reviewId));
    expect(existing.rating).toBe(4.5);
  });

  it("produces one created review and one conflict for concurrent submissions", async () => {
    const newFaculty = "demo-concurrent-faculty";
    await db.insert(faculty).values({
      id: newFaculty,
      universityId: primaryUniversity,
      name: "Concurrent Faculty",
    });
    const results = await Promise.all([
      insertReview(db, {
        ...firstReview,
        id: "demo-race-a",
        facultyId: newFaculty,
      }),
      insertReview(db, {
        ...firstReview,
        id: "demo-race-b",
        facultyId: newFaculty,
      }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    const rows = await db
      .select()
      .from(reviews)
      .where(eq(reviews.facultyId, newFaculty));
    expect(rows).toHaveLength(1);
  });

  it("rejects invalid ratings and cross-tenant reviews", async () => {
    await expect(
      db.insert(reviews).values({
        ...firstReview,
        id: "invalid-rating",
        userId: reviewerId,
        rating: 6,
      }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/CHECK constraint failed/) },
    });
    await expect(
      db.insert(reviews).values({
        ...firstReview,
        id: "cross-tenant",
        facultyId: otherFaculty,
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/FOREIGN KEY constraint failed/),
      },
    });
  });

  it("enforces one vote per user and blocks cross-tenant votes", async () => {
    const vote = {
      universityId: primaryUniversity,
      userId: reviewerId,
      reviewId,
      value: 1,
    };
    await db.insert(votes).values(vote);
    await expect(
      db.insert(votes).values({ ...vote, value: -1 }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/UNIQUE constraint failed/) },
    });
    await expect(
      db.insert(votes).values({ ...vote, userId: otherUser }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/FOREIGN KEY constraint failed/),
      },
    });
  });

  it("stores reply and report targets with referential integrity and rejects repeat reports", async () => {
    await db.insert(replies).values({
      id: "demo-reply",
      universityId: primaryUniversity,
      userId: reviewerId,
      reviewId,
      text: "Reply",
    });
    const report = {
      id: "demo-report",
      universityId: primaryUniversity,
      reporterId: reviewerId,
      targetType: "review" as const,
      targetReviewId: reviewId,
      reason: "spam" as const,
    };
    await db.insert(reports).values(report);
    await expect(
      db.insert(reports).values({ ...report, id: "duplicate-report" }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/UNIQUE constraint failed/) },
    });
    await expect(
      db
        .insert(reports)
        .values({ ...report, id: "invalid-target", targetType: "reply" }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/CHECK constraint failed/) },
    });
    await expect(
      db.insert(reports).values({
        ...report,
        id: "cross-tenant-report",
        targetType: "user",
        targetReviewId: null,
        targetUserId: otherUser,
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/FOREIGN KEY constraint failed/),
      },
    });
  });

  it("retains legacy bookmarks and reactions and rejects cross-university links", async () => {
    const bookmark = { universityId: primaryUniversity, userId, facultyId };
    await db.insert(bookmarks).values(bookmark);
    await db.insert(facultyReactions).values({ ...bookmark, type: "like" });
    await expect(
      db.insert(bookmarks).values({ ...bookmark, facultyId: otherFaculty }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/FOREIGN KEY constraint failed/),
      },
    });
    await expect(
      db.insert(facultyReactions).values({ ...bookmark, type: "dislike" }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/UNIQUE constraint failed/) },
    });
  });

  it("supports account-owned blocks, feedback and devices", async () => {
    await db.insert(blocks).values({
      universityId: primaryUniversity,
      userId,
      blockedUserId: reviewerId,
    });
    await db.insert(feedback).values({
      id: "demo-feedback",
      universityId: primaryUniversity,
      userId,
      category: "bug",
      message: "Demo feedback",
      appVersion: "3.0.0",
      device: "Demo device",
    });
    await db.insert(devices).values({
      universityId: primaryUniversity,
      userId,
      token: "test-device",
    });
    await expect(
      db.insert(blocks).values({
        universityId: primaryUniversity,
        userId,
        blockedUserId: userId,
      }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/CHECK constraint failed/) },
    });
    await expect(
      db.insert(devices).values({
        universityId: otherUniversity,
        userId,
        token: "test-cross-tenant",
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/FOREIGN KEY constraint failed/),
      },
    });
  });
});

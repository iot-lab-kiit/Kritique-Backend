import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { faculty, reviews, users } from "../src/db/schema";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const student: TestUser = { uid: "uid-terms", email: "terms@kiit.ac.in" };
const v2 = { env: { TERMS_VERSION: "2026-12" } };

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await db.insert(users).values({
    id: "user-other",
    universityId: "kiit",
    firebaseUid: "uid-other",
    name: "Other",
    anonName: "Anon Other",
  });
  await db.insert(faculty).values([
    { id: "f-1", universityId: "kiit", name: "One" },
    { id: "f-2", universityId: "kiit", name: "Two" },
  ]);
  await db.insert(reviews).values({
    id: "r-other",
    universityId: "kiit",
    userId: "user-other",
    facultyId: "f-1",
    rating: 3,
    status: "published",
  });
  await call(student, "put", "/v2/me");
});

const accept = (termsVersion: string, options = v2) =>
  call(student, "post", "/v2/me/terms", { body: { termsVersion }, ...options });

describe("terms acceptance", () => {
  it("reports and gates writes until the current version is accepted", async () => {
    const me = await call(student, "get", "/v2/me", v2);
    expect(me.body).toMatchObject({
      termsVersion: null,
      termsAcceptanceRequired: true,
    });

    const blocked = [
      await call(student, "post", "/v2/reviews", {
        ...v2,
        body: { facultyId: "f-2", rating: 4, feedback: "Good." },
      }),
      await call(student, "put", "/v2/reviews/{reviewId}/vote", {
        ...v2,
        path: "/v2/reviews/r-other/vote",
        body: { value: 1 },
      }),
      await call(student, "post", "/v2/reviews/{reviewId}/replies", {
        ...v2,
        path: "/v2/reviews/r-other/replies",
        body: { text: "Hi." },
      }),
    ];
    for (const res of blocked) {
      expect(res.problems).toEqual([]);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ error: { code: "TERMS_REQUIRED" } });
    }

    const reads = await call(student, "get", "/v2/reviews", v2);
    expect(reads.status).toBe(200);
    const block = await call(student, "put", "/v2/blocks/{userId}", {
      ...v2,
      path: "/v2/blocks/user-other",
    });
    expect(block.status).toBe(204);
  });

  it("accepts only the current version and records when", async () => {
    const stale = await accept("2025-01");
    expect(stale.problems).toEqual([]);
    expect(stale.status).toBe(400);
    expect(stale.body).toMatchObject({
      error: { fields: { termsVersion: "INVALID" } },
    });

    const ok = await accept("2026-12");
    expect(ok.problems).toEqual([]);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      termsVersion: "2026-12",
      termsAcceptedAt: expect.stringMatching(/Z$/),
      termsAcceptanceRequired: false,
    });

    const write = await call(student, "post", "/v2/reviews", {
      ...v2,
      body: { facultyId: "f-2", rating: 4, feedback: "Good." },
    });
    expect(write.status).toBe(201);
  });

  it("asks again when the version changes", async () => {
    const me = await call(student, "get", "/v2/me", {
      env: { TERMS_VERSION: "2027-06" },
    });
    expect(me.body).toMatchObject({ termsAcceptanceRequired: true });
  });

  it("doesn't gate writes when no version is configured", async () => {
    const fresh: TestUser = { uid: "uid-fresh", email: "fresh@kiit.ac.in" };
    await call(fresh, "put", "/v2/me");
    const me = await call(fresh, "get", "/v2/me");
    expect(me.body).toMatchObject({ termsAcceptanceRequired: true });
    const write = await call(fresh, "post", "/v2/reviews", {
      body: { facultyId: "f-2", rating: 4, feedback: "Good." },
    });
    expect(write.status).toBe(201);
    const recorded = await call(fresh, "post", "/v2/me/terms", {
      body: { termsVersion: "seen-in-app" },
    });
    expect(recorded.body).toMatchObject({ termsAcceptanceRequired: false });
  });
});

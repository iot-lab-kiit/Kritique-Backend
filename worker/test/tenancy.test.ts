import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { faculty, universities, universityDomains } from "../src/db/schema";
import { applyTestMigrations, env } from "./env";
import { call } from "./helpers";

const db = createDb(env.DB);
// KIIT and kiit.ac.in come from the seed migration.
const kiitUser = { uid: "uid-kiit", email: "student@kiit.ac.in" };
const betaUser = { uid: "uid-beta", email: "student@beta.example" };

beforeAll(async () => {
  await applyTestMigrations();
  await db.insert(universities).values([
    {
      id: "demo-beta",
      slug: "beta",
      name: "Beta University",
      shortName: "Beta",
      providers: ["google"],
    },
    {
      id: "demo-both",
      slug: "both",
      name: "Both University",
      shortName: "Both",
      providers: ["google", "microsoft"],
    },
    {
      id: "demo-closed",
      slug: "closed",
      name: "Closed University",
      shortName: "Closed",
      providers: ["google"],
      status: "inactive",
    },
  ]);
  await db.insert(universityDomains).values([
    { domain: "beta.example", universityId: "demo-beta" },
    { domain: "closed.example", universityId: "demo-closed" },
    { domain: "both.example", universityId: "demo-both" },
  ]);
  await db.insert(faculty).values([
    {
      id: "faculty-kiit",
      universityId: "kiit",
      name: "Kiit Teacher",
      teachingSum: 9,
      teachingCount: 2,
      gradingSum: 8,
      gradingCount: 2,
      attendanceSum: 7,
      attendanceCount: 2,
      approachabilitySum: 10,
      approachabilityCount: 2,
      avgRating: 4.5,
      totalRatings: 2,
    },
    { id: "faculty-beta", universityId: "demo-beta", name: "Beta Teacher" },
  ]);
});

describe("university resolution", () => {
  it.each([
    ["an unknown domain", "someone@gmail.com"],
    ["an inactive university", "someone@closed.example"],
    ["a lookalike subdomain", "someone@kiit.ac.in.evil.example"],
  ])("rejects %s with UNIVERSITY_NOT_SUPPORTED", async (_case, email) => {
    const res = await call({ uid: "uid-x", email }, "get", "/v2/me");
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      error: { code: "UNIVERSITY_NOT_SUPPORTED" },
    });
  });

  it("matches the domain case-insensitively", async () => {
    const res = await call(
      { uid: "uid-upper", email: "Student@KIIT.AC.IN" },
      "get",
      "/v2/me",
    );
    expect(res.status).toBe(404);
  });
});

describe("sign-in providers", () => {
  it.each([
    ["google", "student@kiit.ac.in", 404],
    ["microsoft", "student@kiit.ac.in", 403],
    ["google", "student@both.example", 404],
    ["microsoft", "student@both.example", 404],
    ["password", "student@both.example", 403],
  ])("%s for %s answers %i", async (provider, email, status) => {
    const res = await call({ uid: "uid-p", email, provider }, "get", "/v2/me");
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(status);
    if (status === 403) {
      expect(res.body).toMatchObject({
        error: { code: "PROVIDER_NOT_ALLOWED" },
      });
    }
  });
});

describe("/v2/me", () => {
  it("provisions once, then returns the same account", async () => {
    const before = await call(kiitUser, "get", "/v2/me");
    expect(before.problems).toEqual([]);
    expect(before.status).toBe(404);

    const created = await call(kiitUser, "put", "/v2/me");
    expect(created.problems).toEqual([]);
    expect(created.status).toBe(201);
    expect(created.headers.get("Cache-Control")).toBe("private, no-store");
    expect(created.body).toMatchObject({
      email: kiitUser.email,
      universitySlug: "kiit",
      termsVersion: null,
      termsAcceptanceRequired: true,
    });
    const account = created.body as { id: string; anonName: string };
    expect(account.anonName).toMatch(/^\S+ \S+$/);

    const again = await call(kiitUser, "put", "/v2/me");
    expect(again.status).toBe(200);
    expect(again.body).toEqual(created.body);

    const read = await call(kiitUser, "get", "/v2/me");
    expect(read.problems).toEqual([]);
    expect(read.body).toEqual(created.body);
  });

  it("keeps an account invisible from another university", async () => {
    await call(kiitUser, "put", "/v2/me");
    const moved = { uid: kiitUser.uid, email: "student@beta.example" };

    const read = await call(moved, "get", "/v2/me");
    expect(read.status).toBe(404);

    const provision = await call(moved, "put", "/v2/me");
    expect(provision.problems).toEqual([]);
    expect(provision.status).toBe(403);
    expect(provision.body).toMatchObject({ error: { code: "FORBIDDEN" } });
  });
});

describe("faculty scoping", () => {
  it("reads faculty in the caller's university", async () => {
    const res = await call(kiitUser, "get", "/v2/faculty/{facultyId}", {
      path: "/v2/faculty/faculty-kiit",
    });
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: "faculty-kiit",
      name: "Kiit Teacher",
      department: null,
      photoUrl: null,
      avgRating: 4.5,
      totalRatings: 2,
      criteriaAverages: {
        teaching: 4.5,
        grading: 4,
        attendance: 3.5,
        approachability: 5,
      },
    });
  });

  it("hides another university's faculty", async () => {
    for (const [user, id] of [
      [kiitUser, "faculty-beta"],
      [betaUser, "faculty-kiit"],
    ] as const) {
      const res = await call(user, "get", "/v2/faculty/{facultyId}", {
        path: `/v2/faculty/${id}`,
      });
      expect(res.problems).toEqual([]);
      expect(res.status).toBe(404);
    }
  });
});

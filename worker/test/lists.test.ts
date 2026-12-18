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
  votes,
} from "../src/db/schema";
import { call } from "./helpers";

const db = createDb(env.DB);
const reader = { uid: "uid-reader", email: "reader@kiit.ac.in" };
const outsider = { uid: "uid-out", email: "out@beta.example" };

type Page = {
  items: { id: string; feedback?: string; isMine: boolean; myVote: number }[];
  nextCursor: string | null;
};

const at = (minute: number) =>
  `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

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
  await db.insert(users).values(
    ["reader", "w1", "w2", "w3", "w4", "w5"].map((name) => ({
      id: `user-${name}`,
      universityId: "kiit",
      firebaseUid: `uid-${name}`,
      name,
      anonName: `Anon ${name}`,
    })),
  );
  await db.insert(faculty).values([
    { id: "f-b", universityId: "kiit", name: "Bose" },
    { id: "f-a", universityId: "kiit", name: "Acharya" },
    { id: "f-c", universityId: "kiit", name: "Chand" },
    { id: "f-beta", universityId: "demo-beta", name: "Aaron" },
  ]);
  await db.insert(reviews).values([
    review("r1", "user-w1", 1, { upvotes: 1 }),
    review("r2", "user-w2", 2, { upvotes: 5 }),
    review("r3", "user-w3", 3, { downvotes: 2 }),
    review("r4", "user-reader", 4, {
      feedback: "my own darn words",
      maskedFeedback: "my own d*** words",
    }),
    review("r-pending", "user-w4", 5, { status: "pending" }),
  ]);
  await db.insert(votes).values({
    universityId: "kiit",
    userId: "user-reader",
    reviewId: "r2",
    value: 1,
  });
});

function review(
  id: string,
  userId: string,
  minute: number,
  extra: Partial<typeof reviews.$inferInsert> = {},
): typeof reviews.$inferInsert {
  return {
    id,
    universityId: "kiit",
    userId,
    facultyId: "f-a",
    rating: 4,
    status: "published",
    createdAt: at(minute),
    updatedAt: at(minute),
    ...extra,
  };
}

async function list(template: string, path: string, user = reader) {
  const res = await call(user, "get", template, { path });
  expect(res.problems).toEqual([]);
  return res;
}

describe("listFaculty", () => {
  it("pages by name within the caller's university", async () => {
    const first = await list("/v2/faculty", "/v2/faculty?limit=2");
    const page = first.body as {
      items: { name: string }[];
      nextCursor: string | null;
    };
    expect(page.items.map((f) => f.name)).toEqual(["Acharya", "Bose"]);
    const second = await list(
      "/v2/faculty",
      `/v2/faculty?limit=2&cursor=${page.nextCursor}`,
    );
    expect(second.body).toMatchObject({
      items: [{ name: "Chand" }],
      nextCursor: null,
    });
  });

  it("caps limit at 50", async () => {
    const res = await list("/v2/faculty", "/v2/faculty?limit=51");
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: { fields: { limit: "OUT_OF_RANGE" } },
    });
  });

  it("rejects a cursor from a different list", async () => {
    const reviewsPage = (await list("/v2/reviews", "/v2/reviews?limit=1"))
      .body as Page;
    const res = await list(
      "/v2/faculty",
      `/v2/faculty?cursor=${reviewsPage.nextCursor}`,
    );
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: { fields: { cursor: "INVALID" } },
    });
  });
});

describe("review lists", () => {
  it("has no duplicates or gaps when a review arrives between fetches", async () => {
    const first = (
      await list(
        "/v2/faculty/{facultyId}/reviews",
        "/v2/faculty/f-a/reviews?limit=2",
      )
    ).body as Page;
    expect(first.items.map((r) => r.id)).toEqual(["r4", "r3"]);

    await db
      .insert(reviews)
      .values(review("r-new", "user-w5", 30, { facultyId: "f-a" }));

    const second = (
      await list(
        "/v2/faculty/{facultyId}/reviews",
        `/v2/faculty/f-a/reviews?limit=2&cursor=${first.nextCursor}`,
      )
    ).body as Page;
    expect(second.items.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(second.nextCursor).toBeNull();
    await db.delete(reviews).where(eq(reviews.id, "r-new"));
  });

  it("orders by net votes for sort=helpful and keeps the cursor on that sort", async () => {
    const first = (
      await list(
        "/v2/faculty/{facultyId}/reviews",
        "/v2/faculty/f-a/reviews?sort=helpful&limit=2",
      )
    ).body as Page;
    expect(first.items.map((r) => r.id)).toEqual(["r2", "r1"]);
    const rest = (
      await list(
        "/v2/faculty/{facultyId}/reviews",
        `/v2/faculty/f-a/reviews?sort=helpful&cursor=${first.nextCursor}`,
      )
    ).body as Page;
    expect(rest.items.map((r) => r.id)).toEqual(["r4", "r3"]);

    const wrongSort = await list(
      "/v2/faculty/{facultyId}/reviews",
      `/v2/faculty/f-a/reviews?sort=newest&cursor=${first.nextCursor}`,
    );
    expect(wrongSort.status).toBe(400);
  });

  it("shows published reviews only, with the viewer's vote and ownership", async () => {
    const page = (await list("/v2/reviews", "/v2/reviews")).body as Page;
    expect(page.items.map((r) => r.id)).toEqual(["r4", "r3", "r2", "r1"]);
    const byId = Object.fromEntries(page.items.map((r) => [r.id, r]));
    expect(byId.r2).toMatchObject({ myVote: 1, isMine: false });
    expect(byId.r4).toMatchObject({
      isMine: true,
      feedback: "my own darn words",
    });
  });

  it("serves masked feedback to everyone but the author", async () => {
    await call({ uid: "uid-w1", email: "w1@kiit.ac.in" }, "put", "/v2/me");
    const page = (
      await list("/v2/reviews", "/v2/reviews", {
        uid: "uid-w1",
        email: "w1@kiit.ac.in",
      })
    ).body as Page;
    expect(page.items.find((r) => r.id === "r4")).toMatchObject({
      isMine: false,
      feedback: "my own d*** words",
    });
  });

  it("lists the caller's history in every moderation state", async () => {
    const w4 = { uid: "uid-w4", email: "w4@kiit.ac.in" };
    const page = (await list("/v2/me/reviews", "/v2/me/reviews", w4))
      .body as Page;
    expect(page.items).toMatchObject([{ id: "r-pending", isMine: true }]);
  });

  it("is empty before the account exists", async () => {
    const res = await list("/v2/me/reviews", "/v2/me/reviews", {
      uid: "uid-new",
      email: "new@kiit.ac.in",
    });
    expect(res.body).toEqual({ items: [], nextCursor: null });
  });

  it("hides another university's reviews and faculty", async () => {
    expect(
      ((await list("/v2/reviews", "/v2/reviews", outsider)).body as Page).items,
    ).toEqual([]);
    const res = await list(
      "/v2/faculty/{facultyId}/reviews",
      "/v2/faculty/f-a/reviews",
      outsider,
    );
    expect(res.status).toBe(404);
  });
});

import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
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
const author = student("author");
const voter = student("voter");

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
  await db.insert(users).values({
    id: "user-author",
    universityId: "kiit",
    firebaseUid: author.uid,
    name: "Author",
    anonName: "Anon Author",
  });
  await db
    .insert(faculty)
    .values({ id: "f-1", universityId: "kiit", name: "One" });
  await db.insert(reviews).values([
    {
      id: "r-1",
      universityId: "kiit",
      userId: "user-author",
      facultyId: "f-1",
      rating: 4,
      status: "published",
    },
  ]);
  await call(voter, "put", "/v2/me");
});

const path = (id = "r-1") => ({ path: `/v2/reviews/${id}/vote` });
const vote = (user: TestUser, value: number, id = "r-1") =>
  call(user, "put", "/v2/reviews/{reviewId}/vote", {
    ...path(id),
    body: { value },
  });
const unvote = (user: TestUser, id = "r-1") =>
  call(user, "delete", "/v2/reviews/{reviewId}/vote", path(id));
const counts = (user: TestUser, id = "r-1") =>
  call(user, "get", "/v2/reviews/{reviewId}/vote", path(id));

describe("review votes", () => {
  it("sets, switches and clears a vote", async () => {
    const up = await vote(voter, 1);
    expect(up.problems).toEqual([]);
    expect(up.body).toEqual({ upvotes: 1, downvotes: 0, myVote: 1 });

    expect((await vote(voter, 1)).body).toEqual({
      upvotes: 1,
      downvotes: 0,
      myVote: 1,
    });

    const down = await vote(voter, -1);
    expect(down.body).toEqual({ upvotes: 0, downvotes: 1, myVote: -1 });

    const read = await counts(voter);
    expect(read.problems).toEqual([]);
    expect(read.body).toEqual({ upvotes: 0, downvotes: 1, myVote: -1 });

    const cleared = await unvote(voter);
    expect(cleared.problems).toEqual([]);
    expect(cleared.body).toEqual({ upvotes: 0, downvotes: 0, myVote: 0 });
    expect((await unvote(voter)).body).toEqual({
      upvotes: 0,
      downvotes: 0,
      myVote: 0,
    });
  });

  it("refuses a vote on your own review", async () => {
    const res = await vote(author, 1);
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      error: { code: "CANNOT_VOTE_OWN_REVIEW" },
    });
  });

  it("validates the value", async () => {
    const res = await vote(voter, 0);
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { fields: { value: "INVALID" } } });
  });

  it("keeps counts exact under concurrent votes", async () => {
    const voters = Array.from({ length: 9 }, (_, i) => student(`crowd${i}`));
    await Promise.all(voters.map((user) => call(user, "put", "/v2/me")));
    await Promise.all(
      voters.map((user, i) => vote(user, i % 3 === 0 ? -1 : 1)),
    );
    await Promise.all(voters.slice(0, 3).map((user) => vote(user, 1)));
    expect((await counts(voter)).body).toEqual({
      upvotes: 7,
      downvotes: 2,
      myVote: 0,
    });
    await Promise.all(voters.slice(0, 4).map((user) => unvote(user)));
    expect((await counts(voter)).body).toEqual({
      upvotes: 4,
      downvotes: 1,
      myVote: 0,
    });

    const list = await call(voter, "get", "/v2/reviews");
    expect(list.body).toMatchObject({
      items: [{ id: "r-1", upvotes: 4, downvotes: 1 }],
    });
  });

  it("answers 404 for unpublished reviews and other universities", async () => {
    await db
      .insert(reviews)
      .values({
        id: "r-hidden",
        universityId: "kiit",
        userId: "user-author",
        facultyId: "f-1",
        rating: 2,
        status: "hidden",
      })
      .onConflictDoNothing();
    expect((await vote(voter, 1, "r-hidden")).status).toBe(404);
    const outsider = { uid: "uid-out", email: "out@beta.example" };
    await call(outsider, "put", "/v2/me");
    const res = await vote(outsider, 1);
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(404);
    expect((await counts(outsider)).status).toBe(404);
  });
});

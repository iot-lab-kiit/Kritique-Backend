import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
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
const blocker: TestUser = { uid: "uid-blocker", email: "blocker@kiit.ac.in" };
const bystander: TestUser = { uid: "uid-by", email: "by@kiit.ac.in" };

type Page = { items: { id: string }[] };
const ids = (body: unknown) => (body as Page).items.map((item) => item.id);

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
    [
      ["user-troll", "kiit"],
      ["user-nice", "kiit"],
      ["user-beta", "demo-beta"],
    ].map(([id, universityId]) => ({
      id,
      universityId,
      firebaseUid: `uid-${id}`,
      name: id,
      anonName: `Anon ${id}`,
    })),
  );
  await db
    .insert(faculty)
    .values({ id: "f-1", universityId: "kiit", name: "One" });
  await db.insert(reviews).values(
    ["troll", "nice"].map((who) => ({
      id: `r-${who}`,
      universityId: "kiit",
      userId: `user-${who}`,
      facultyId: "f-1",
      rating: 3,
      status: "published" as const,
    })),
  );
  await db.insert(replies).values(
    ["troll", "nice"].map((who) => ({
      id: `reply-${who}`,
      universityId: "kiit",
      reviewId: "r-nice",
      userId: `user-${who}`,
      text: `From ${who}.`,
      status: "published" as const,
    })),
  );
  for (const user of [blocker, bystander]) await call(user, "put", "/v2/me");
});

const block = (userId: string, user = blocker) =>
  call(user, "put", "/v2/blocks/{userId}", { path: `/v2/blocks/${userId}` });
const unblock = (userId: string) =>
  call(blocker, "delete", "/v2/blocks/{userId}", {
    path: `/v2/blocks/${userId}`,
  });

const views = async (user: TestUser) => ({
  reviews: ids((await call(user, "get", "/v2/reviews")).body),
  facultyReviews: ids(
    (
      await call(user, "get", "/v2/faculty/{facultyId}/reviews", {
        path: "/v2/faculty/f-1/reviews",
      })
    ).body,
  ),
  replies: ids(
    (
      await call(user, "get", "/v2/reviews/{reviewId}/replies", {
        path: "/v2/reviews/r-nice/replies",
      })
    ).body,
  ),
  trollReply: (
    await call(user, "get", "/v2/replies/{replyId}", {
      path: "/v2/replies/reply-troll",
    })
  ).status,
});

describe("blocks", () => {
  it("hides a blocked user's reviews and replies from the blocker only", async () => {
    const res = await block("user-troll");
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(204);
    expect((await block("user-troll")).status).toBe(204);

    expect(await views(blocker)).toEqual({
      reviews: ["r-nice"],
      facultyReviews: ["r-nice"],
      replies: ["reply-nice"],
      trollReply: 404,
    });
    const other = await views(bystander);
    expect(other.reviews).toContain("r-troll");
    expect(other.replies).toContain("reply-troll");
    expect(other.trollReply).toBe(200);
  });

  it("shows the content again after unblocking", async () => {
    const res = await unblock("user-troll");
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(204);
    expect((await unblock("user-troll")).status).toBe(204);
    const after = await views(blocker);
    expect(after.reviews).toContain("r-troll");
    expect(after.trollReply).toBe(200);
  });

  it("refuses self-blocks, unknown users and other universities", async () => {
    const me = (await call(blocker, "get", "/v2/me")).body as { id: string };
    const self = await block(me.id);
    expect(self.problems).toEqual([]);
    expect(self.status).toBe(400);
    for (const id of ["no-such-user", "user-beta"]) {
      const res = await block(id);
      expect(res.problems).toEqual([]);
      expect(res.status).toBe(404);
    }
  });
});

import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  blocks,
  faculty,
  replies,
  reviews,
  universities,
  universityDomains,
  users,
} from "../src/db/schema";
import { applyTestMigrations, env } from "./env";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const blocker: TestUser = { uid: "uid-blocker", email: "blocker@kiit.ac.in" };
const bystander: TestUser = { uid: "uid-by", email: "by@kiit.ac.in" };

type Page = { items: { id: string }[] };
const ids = (body: unknown) => (body as Page).items.map((item) => item.id);

beforeAll(async () => {
  await applyTestMigrations();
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

  it("lists the caller's blocked users, newest first, by anonymous name", async () => {
    const list = async (user: TestUser, query = "") => {
      const res = await call(user, "get", "/v2/blocks", {
        path: `/v2/blocks${query}`,
      });
      expect(res.problems).toEqual([]);
      return {
        status: res.status,
        ...(res.body as Page & { nextCursor: string | null }),
      };
    };
    expect((await list(blocker)).items).toEqual([]);
    for (const [who, day] of [
      ["nice", 1],
      ["troll", 2],
    ] as const) {
      await block(`user-${who}`);
      await db
        .update(blocks)
        .set({ createdAt: `2026-01-0${day}T00:00:00.000Z` })
        .where(eq(blocks.blockedUserId, `user-${who}`));
    }

    const first = await list(blocker, "?limit=1");
    expect(first.items).toEqual([
      {
        id: "user-troll",
        anonName: "Anon user-troll",
        blockedAt: "2026-01-02T00:00:00.000Z",
      },
    ]);
    const second = await list(blocker, `?limit=1&cursor=${first.nextCursor}`);
    expect(ids(second)).toEqual(["user-nice"]);
    expect(second.nextCursor).toBeNull();
    expect((await list(blocker, "?cursor=bad")).status).toBe(400);

    expect((await list(bystander)).items).toEqual([]);
    const visitor = { uid: "uid-new", email: "new@kiit.ac.in" };
    expect((await list(visitor)).items).toEqual([]);

    await unblock("user-troll");
    expect(ids(await list(blocker))).toEqual(["user-nice"]);
    await unblock("user-nice");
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

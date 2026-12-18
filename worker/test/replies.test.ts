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
const alice = student("alice");
const bob = student("bob");

type Reply = { id: string; text: string; isMine: boolean; status: string };
type Page = { items: Reply[]; nextCursor: string | null };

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
  await db.insert(faculty).values(
    ["r-1", "r-2", "r-gone"].map((id) => ({
      id: `f-${id}`,
      universityId: "kiit",
      name: id,
    })),
  );
  await db.insert(reviews).values(
    ["r-1", "r-2", "r-gone"].map((id) => ({
      id,
      universityId: "kiit",
      userId: "user-author",
      facultyId: `f-${id}`,
      rating: 4,
      status: "published" as const,
    })),
  );
  for (const user of [alice, bob]) await call(user, "put", "/v2/me");
});

const post = (user: TestUser, text: string, reviewId = "r-1") =>
  call(user, "post", "/v2/reviews/{reviewId}/replies", {
    path: `/v2/reviews/${reviewId}/replies`,
    body: { text },
  });
const list = (user: TestUser, query = "", reviewId = "r-1") =>
  call(user, "get", "/v2/reviews/{reviewId}/replies", {
    path: `/v2/reviews/${reviewId}/replies${query}`,
  });
const one = (
  user: TestUser,
  method: "get" | "patch" | "delete",
  id: string,
  body?: unknown,
) =>
  call(user, method, "/v2/replies/{replyId}", {
    path: `/v2/replies/${id}`,
    body,
  });
const replyCount = async (id: string) =>
  (await db.select().from(reviews).where(eq(reviews.id, id)))[0].replyCount;

describe("replies", () => {
  it("creates replies, counts them and pages oldest first", async () => {
    const first = await post(alice, "Agreed, the labs were great.");
    expect(first.problems).toEqual([]);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      reviewId: "r-1",
      isMine: true,
      status: "published",
    });
    await post(bob, "Not my experience.");
    await post(alice, "Fair enough.");
    expect(await replyCount("r-1")).toBe(3);

    const page1 = await list(bob, "?limit=2");
    expect(page1.problems).toEqual([]);
    const body1 = page1.body as Page;
    expect(body1.items.map((r) => r.text)).toEqual([
      "Agreed, the labs were great.",
      "Not my experience.",
    ]);
    expect(body1.items.map((r) => r.isMine)).toEqual([false, true]);
    const page2 = (await list(bob, `?limit=2&cursor=${body1.nextCursor}`))
      .body as Page;
    expect(page2).toMatchObject({
      items: [{ text: "Fair enough." }],
      nextCursor: null,
    });

    const wrongReview = await list(bob, `?cursor=${body1.nextCursor}`, "r-2");
    expect(wrongReview.status).toBe(400);
  });

  it("rejects severe language and masks the rest for non-authors", async () => {
    const rejected = await post(alice, "what a retard");
    expect(rejected.problems).toEqual([]);
    expect(rejected.status).toBe(422);
    expect(rejected.body).toMatchObject({
      error: { fields: { text: "PROHIBITED_LANGUAGE" } },
    });

    const masked = await post(alice, "biatch please", "r-2");
    const { id } = masked.body as Reply;
    expect(((await one(alice, "get", id)).body as Reply).text).toBe(
      "biatch please",
    );
    const seen = await one(bob, "get", id);
    expect(seen.problems).toEqual([]);
    expect((seen.body as Reply).text).toBe("b***** please");
  });

  it("lets only the author edit or delete", async () => {
    const created = await post(alice, "First take.", "r-2");
    const { id } = created.body as Reply;
    const before = await replyCount("r-2");

    const byOther = await one(bob, "patch", id, { text: "Hijacked." });
    expect(byOther.problems).toEqual([]);
    expect(byOther.status).toBe(403);
    expect((await one(bob, "delete", id)).status).toBe(403);

    const edited = await one(alice, "patch", id, { text: "Second take." });
    expect(edited.problems).toEqual([]);
    expect(edited.body).toMatchObject({ id, text: "Second take." });

    const deleted = await one(alice, "delete", id);
    expect(deleted.problems).toEqual([]);
    expect(deleted.status).toBe(204);
    expect(await replyCount("r-2")).toBe(before - 1);
    expect((await one(alice, "get", id)).status).toBe(404);
  });

  it("shows others' unpublished replies to nobody but their author", async () => {
    const [bobRow] = await db
      .select()
      .from(users)
      .where(eq(users.firebaseUid, bob.uid));
    await db.insert(replies).values({
      id: "reply-pending",
      universityId: "kiit",
      reviewId: "r-1",
      userId: bobRow.id,
      text: "Waiting for moderation.",
      status: "pending",
    });
    expect((await one(alice, "get", "reply-pending")).status).toBe(404);
    expect(
      (await one(alice, "patch", "reply-pending", { text: "x" })).status,
    ).toBe(404);
    expect((await one(bob, "get", "reply-pending")).status).toBe(200);
    const aliceView = (await list(alice)).body as Page;
    expect(aliceView.items.map((r) => r.text)).not.toContain(
      "Waiting for moderation.",
    );
  });

  it("removes replies with their review", async () => {
    const { id } = (await post(alice, "Soon gone.", "r-gone")).body as Reply;
    await call(author, "delete", "/v2/reviews/{reviewId}", {
      path: "/v2/reviews/r-gone",
    });
    expect((await one(alice, "get", id)).status).toBe(404);
    expect((await list(alice, "", "r-gone")).status).toBe(404);
  });

  it("hides replies from other universities", async () => {
    const outsider = { uid: "uid-out", email: "out@beta.example" };
    await call(outsider, "put", "/v2/me");
    const res = await list(outsider);
    expect(res.problems).toEqual([]);
    expect(res.status).toBe(404);
    expect((await post(outsider, "hello")).status).toBe(404);
  });
});

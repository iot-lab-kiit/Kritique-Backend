import { eq } from "drizzle-orm";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createDb } from "../src/db/client";
import {
  faculty,
  moderationJobs,
  replies,
  reviews,
  users,
} from "../src/db/schema";
import { moderateNext } from "../src/jobs/moderation";
import {
  isVerdict,
  type Moderator,
  ollamaModerator,
} from "../src/lib/moderation";
import { applyTestMigrations, env } from "./env";
import { call, stars, type TestUser } from "./helpers";

const db = createDb(env.DB);
const author: TestUser = { uid: "uid-author", email: "author@kiit.ac.in" };
const reader: TestUser = { uid: "uid-reader", email: "reader@kiit.ac.in" };
const flag: Moderator = async () => ({ decision: "flag", category: "abuse" });
const allow: Moderator = async () => ({
  decision: "allow",
  category: "praise",
});
const down: Moderator = async () => {
  throw new Error("connection refused");
};

const job = async (targetId: string) => {
  const rows = await db.select().from(moderationJobs);
  return rows.find((r) => r.reviewId === targetId || r.replyId === targetId);
};
const reviewStatus = async (id: string) =>
  (await db.select().from(reviews).where(eq(reviews.id, id)))[0].status;
const stats = async () =>
  (await db.select().from(faculty).where(eq(faculty.id, "f-1")))[0];

const post = async (feedback = "bahut accha padhate hain") => {
  const { status, body, problems } = await call(author, "post", "/v2/reviews", {
    body: { facultyId: "f-1", criteria: stars(4), feedback },
  });
  expect(problems).toEqual([]);
  expect(status).toBe(201);
  return body as { id: string; status: string };
};
const edit = (id: string, body: object) =>
  call(author, "patch", "/v2/reviews/{reviewId}", {
    path: `/v2/reviews/${id}`,
    body,
  });

beforeAll(async () => {
  await applyTestMigrations();
  await db.insert(users).values(
    ["author", "reader"].map((name) => ({
      id: `user-${name}`,
      universityId: "kiit",
      firebaseUid: `uid-${name}`,
      name,
      anonName: `Anon ${name}`,
    })),
  );
  await db
    .insert(faculty)
    .values({ id: "f-1", universityId: "kiit", name: "F" });
});
beforeEach(async () => {
  await db.delete(reviews);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("reviews", () => {
  it("publishes at once, then keeps an allowed review", async () => {
    const review = await post();
    expect(review.status).toBe("published");
    expect(await job(review.id)).toMatchObject({
      status: "queued",
      attempts: 0,
    });

    const moderator = vi.fn(allow);
    expect(await moderateNext(db, moderator)).toBe(true);
    expect(moderator).toHaveBeenCalledWith("bahut accha padhate hain");
    expect(await reviewStatus(review.id)).toBe("published");
    expect(await job(review.id)).toMatchObject({ status: "allowed" });
    expect(await moderateNext(db, moderator)).toBe(false);
  });

  it("hides a flagged review from others and from the ratings", async () => {
    const { id } = await post();
    expect((await stats()).totalRatings).toBe(1);
    await moderateNext(db, flag);

    expect(await reviewStatus(id)).toBe("hidden");
    expect(await job(id)).toMatchObject({
      status: "flagged",
      category: "abuse",
    });
    expect((await stats()).totalRatings).toBe(0);
    const list = await call(reader, "get", "/v2/faculty/{facultyId}/reviews", {
      path: "/v2/faculty/f-1/reviews",
    });
    expect(list.status).toBe(200);
    expect((list.body as { items: unknown[] }).items).toEqual([]);
  });

  it("checks the text as written, not the masked copy", async () => {
    await post("kutta");
    const moderator = vi.fn(allow);
    await moderateNext(db, moderator);
    expect(moderator).toHaveBeenCalledWith("kutta");
  });

  it("stays published and retries later when the check fails", async () => {
    const { id } = await post();
    const now = new Date();
    expect(await moderateNext(db, down, now)).toBe(true);
    expect(await reviewStatus(id)).toBe("published");
    expect(await job(id)).toMatchObject({ status: "queued", attempts: 1 });

    const later = (ms: number) => new Date(now.getTime() + ms);
    expect(await moderateNext(db, flag, later(59_000))).toBe(false);
    expect(await moderateNext(db, flag, later(60_000))).toBe(true);
    expect(await reviewStatus(id)).toBe("hidden");
  });

  it("waits at most an hour between retries", async () => {
    const { id } = await post();
    await db.update(moderationJobs).set({ attempts: 5000 });
    const now = new Date();
    await moderateNext(db, down, now);
    expect((await job(id))?.runAt).toBe(
      new Date(now.getTime() + 3_600_000).toISOString(),
    );
  });

  it("checks new text again, but not an edit that keeps the text", async () => {
    const { id } = await post();
    await moderateNext(db, allow);

    await edit(id, { criteria: stars(2) });
    await edit(id, { feedback: "bahut accha padhate hain" });
    expect(await moderateNext(db, flag)).toBe(false);

    await edit(id, { feedback: "something else" });
    expect(await job(id)).toMatchObject({ status: "queued", category: null });
    await moderateNext(db, flag);
    expect(await reviewStatus(id)).toBe("hidden");
  });

  it("ignores an answer about text that was edited meanwhile", async () => {
    const { id } = await post("old text");
    await moderateNext(db, async (text) => {
      expect(text).toBe("old text");
      await edit(id, { feedback: "new text" });
      return flag(text);
    });
    expect(await reviewStatus(id)).toBe("published");
    expect(await job(id)).toMatchObject({ status: "queued", attempts: 0 });

    const moderator = vi.fn(allow);
    await moderateNext(db, moderator);
    expect(moderator).toHaveBeenCalledWith("new text");
  });

  it("survives the review being deleted during the check", async () => {
    const { id } = await post();
    await moderateNext(db, async (text) => {
      await db.delete(reviews).where(eq(reviews.id, id));
      return flag(text);
    });
    expect(await job(id)).toBeUndefined();
    expect(await moderateNext(db, allow)).toBe(false);
  });

  it("never republishes hidden content, even after a clean edit", async () => {
    const { id } = await post();
    await moderateNext(db, flag);
    await edit(id, { feedback: "clean text" });
    await moderateNext(db, allow);
    expect(await reviewStatus(id)).toBe("hidden");
    expect(await job(id)).toMatchObject({ status: "allowed" });
  });

  it("queues nothing when the review is refused", async () => {
    await post();
    const second = await call(author, "post", "/v2/reviews", {
      body: { facultyId: "f-1", criteria: stars(1), feedback: "again" },
    });
    expect(second.status).toBe(409);
    expect(await db.select().from(moderationJobs)).toHaveLength(1);
  });
});

describe("replies", () => {
  it("publishes, hides when flagged, and checks edits again", async () => {
    const { id: reviewId } = await post();
    await moderateNext(db, allow);
    const created = await call(
      reader,
      "post",
      "/v2/reviews/{reviewId}/replies",
      { path: `/v2/reviews/${reviewId}/replies`, body: { text: "a reply" } },
    );
    expect(created.status).toBe(201);
    const { id } = created.body as { id: string };
    await moderateNext(db, allow);
    expect(await job(id)).toMatchObject({ status: "allowed" });

    const patch = (text: string) =>
      call(reader, "patch", "/v2/replies/{replyId}", {
        path: `/v2/replies/${id}`,
        body: { text },
      });
    await patch("a reply");
    expect(await moderateNext(db, flag)).toBe(false);
    await patch("an edited reply");
    await moderateNext(db, flag);

    const [reply] = await db.select().from(replies).where(eq(replies.id, id));
    expect(reply.status).toBe("hidden");
    const [review] = await db
      .select()
      .from(reviews)
      .where(eq(reviews.id, reviewId));
    expect(review).toMatchObject({ status: "published", replyCount: 0 });
  });
});

describe("ollamaModerator", () => {
  const answer = (content: unknown) =>
    vi.stubGlobal("fetch", async () => Response.json({ message: { content } }));
  const check = ollamaModerator("http://ollama.test:11434");

  it("returns a clear answer", async () => {
    answer('{"decision":"flag","category":"threat"}');
    expect(await check("x")).toEqual({ decision: "flag", category: "threat" });
  });

  it.each([
    undefined,
    "",
    "null",
    "allow",
    '{"decision":"allow"',
    '{"decision":"maybe","category":"abuse"}',
    '{"decision":"allow","category":"abuse"}',
    '{"decision":"flag"}',
  ])("rejects %s without quoting it", async (content) => {
    answer(content);
    await expect(check("x")).rejects.toThrow("Ollama gave an invalid answer");
  });

  it("rejects HTTP errors", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    await expect(check("x")).rejects.toThrow("Ollama answered 500");
  });

  it("matches categories to decisions", () => {
    expect(isVerdict({ decision: "allow", category: "neutral" })).toBe(true);
    expect(isVerdict({ decision: "flag", category: "neutral" })).toBe(false);
    expect(isVerdict(null)).toBe(false);
  });
});

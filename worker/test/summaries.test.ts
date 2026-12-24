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
  facultySummaries,
  moderationJobs,
  reviews,
  users,
} from "../src/db/schema";
import { createSummaryJob } from "../src/jobs/summaries";
import type { Moderator } from "../src/lib/moderation";
import { ollamaSummarizer, toSummary } from "../src/lib/summary";
import { applyTestMigrations, env } from "./env";
import { call } from "./helpers";

const db = createDb(env.DB);
const summary = {
  teaching: "Students say the pace is good.",
  marking: "Students say the marking is fair.",
  strictness: null,
};
const summarize = vi.fn(async (_reviews: string[]) => summary);
const allow: Moderator = async () => ({ decision: "allow", category: "none" });

/** Adds a review by student `n`; a higher `n` is newer. */
const add = async (n: number, values: object = {}) => {
  await db.insert(reviews).values({
    id: `r-${n}`,
    universityId: "kiit",
    facultyId: "f-1",
    userId: `user-${n}`,
    rating: 4,
    feedback: `review ${n}`,
    status: "published",
    createdAt: `2026-01-0${n}T00:00:00.000Z`,
    updatedAt: `2026-01-0${n}T00:00:00.000Z`,
    ...values,
  });
};
/** Runs a fresh job once, so its one-minute wait never applies. */
const run = (moderator = allow) => createSummaryJob(db, summarize, moderator)();
const shown = async (enabled = true) => {
  const { status, body, problems } = await call(
    { uid: "uid-1", email: "one@kiit.ac.in" },
    "get",
    "/v2/faculty/{facultyId}",
    { path: "/v2/faculty/f-1", env: { AI_SUMMARIES: enabled } },
  );
  expect(problems).toEqual([]);
  expect(status).toBe(200);
  return (body as { aiSummary?: unknown }).aiSummary;
};

beforeAll(async () => {
  await applyTestMigrations();
  await db.insert(users).values(
    [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `user-${n}`,
      universityId: "kiit",
      firebaseUid: `uid-${n}`,
      name: `Student ${n}`,
      anonName: `Anon ${n}`,
    })),
  );
  await db
    .insert(faculty)
    .values({ id: "f-1", universityId: "kiit", name: "F" });
});
beforeEach(async () => {
  await db.delete(facultySummaries);
  await db.delete(reviews);
  for (const n of [1, 2, 3]) await add(n);
  summarize.mockReset().mockImplementation(async () => summary);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("writing summaries", () => {
  it("waits for 4 written, published reviews", async () => {
    await add(4, { feedback: " " });
    await add(5, { status: "hidden" });
    expect(await run()).toBe(false);
    expect(await shown()).toEqual({ status: "tooFewReviews" });

    await add(6, { feedback: "rude word", maskedFeedback: "rude ****" });
    expect(await shown()).toBeUndefined();
    expect(await run()).toBe(true);
    expect(summarize).toHaveBeenCalledWith([
      "rude ****",
      "review 3",
      "review 2",
      "review 1",
    ]);
    expect(await shown()).toEqual({
      status: "ready",
      ...summary,
      reviewCount: 4,
      generatedAt: expect.any(String),
    });
    expect(await shown(false)).toBeUndefined();
  });

  it("writes again only after 2 new reviews", async () => {
    await add(4);
    await run();
    await db.update(reviews).set({ feedback: "edited" });
    await add(5);
    expect(await run()).toBe(false);
    await add(6);
    expect(await run()).toBe(true);
    expect(await shown()).toMatchObject({ reviewCount: 6 });
    expect(await run()).toBe(false);
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it("leaves out reviews still waiting for their AI check", async () => {
    await add(4);
    await db
      .insert(moderationJobs)
      .values({ id: "j-1", universityId: "kiit", reviewId: "r-4" });
    expect(await run()).toBe(false);
    await db.update(moderationJobs).set({ status: "allowed" });
    expect(await run()).toBe(true);
  });

  it("looks for work once a minute and retries a failure after an hour", async () => {
    const job = createSummaryJob(db, summarize, allow);
    expect(await job(0)).toBe(false);
    await add(4);
    expect(await job(59_000)).toBe(false);

    summarize.mockRejectedValueOnce(new Error("connection refused"));
    expect(await job(60_000)).toBe(true);
    expect(await shown()).toBeUndefined();
    expect(await job(60_000)).toBe(false);
    expect(await job(3_600_000)).toBe(false);
    expect(await job(3_660_000)).toBe(true);
    expect(await shown()).toMatchObject({ status: "ready" });
  });
});

describe("showing summaries", () => {
  it("stops when a review it used is hidden, deleted or emptied", async () => {
    await add(4);
    await add(5);
    await run();
    const ready = { status: "ready", reviewCount: 5 };
    expect(await shown()).toMatchObject(ready);

    const first = eq(reviews.id, "r-1");
    await db.update(reviews).set({ status: "hidden" }).where(first);
    expect(await shown()).toBeUndefined();
    await db.update(reviews).set({ status: "published" }).where(first);
    expect(await shown()).toMatchObject(ready);
    await db.update(reviews).set({ feedback: null }).where(first);
    expect(await shown()).toBeUndefined();
    await db.delete(reviews).where(first);
    expect(await shown()).toBeUndefined();
    expect(await run()).toBe(false);
  });

  it("never shows a summary the AI check flagged, or an empty one", async () => {
    await add(4);
    await run(async () => ({ decision: "flag", category: "abuse" }));
    expect(await shown()).toBeUndefined();
    expect(await run()).toBe(false);

    await db.delete(facultySummaries);
    const moderator = vi.fn(allow);
    summarize.mockResolvedValueOnce({
      teaching: null,
      marking: null,
      strictness: null,
    } as never);
    expect(await run(moderator)).toBe(true);
    expect(moderator).not.toHaveBeenCalled();
    expect(await shown()).toBeUndefined();
  });
});

describe("the model's answer", () => {
  const none = { reviews: [], text: "" };

  it("keeps parts that two reviews support and no excluded one touches", () => {
    const parts = {
      teaching: { reviews: [1, 2], text: " Clear. " },
      marking: { reviews: [3, 3, 9], text: "Fair." },
      strictness: { reviews: [1, 2, 4], text: "Takes money." },
    };
    expect(toSummary({ excluded: [4], ...parts }, 4)).toEqual({
      teaching: "Clear.",
      marking: null,
      strictness: null,
    });
  });

  it("sends the newest 40 reviews that fit, and rejects a bad answer", async () => {
    const answer = { excluded: [], teaching: none, marking: none };
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) =>
      Response.json({ message: { content: JSON.stringify(answer) } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ask = ollamaSummarizer("http://ollama:11434");
    const sent = (call: number) =>
      JSON.parse(
        JSON.parse(String(fetchMock.mock.calls[call][1].body)).messages[1]
          .content,
      );

    await expect(ask(Array(50).fill("ok"))).rejects.toThrow(
      "Ollama gave an invalid answer",
    );
    expect(sent(0)).toHaveLength(40);
    Object.assign(answer, { strictness: none });
    expect(await ask(["a".repeat(5_000), "b".repeat(2_000), "c"])).toEqual({
      teaching: null,
      marking: null,
      strictness: null,
    });
    expect(sent(1)).toEqual([{ number: 1, review: "a".repeat(5_000) }]);
  });
});

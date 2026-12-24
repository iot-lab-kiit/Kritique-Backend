import { eq } from "drizzle-orm";
import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";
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
  blocks,
  bookmarks,
  devices,
  faculty,
  notificationJobs,
  replies,
  reviews,
  users,
  votes,
} from "../src/db/schema";
import { moderateNext } from "../src/jobs/moderation";
import { dropStale, notifyNext } from "../src/jobs/notify";
import { createFcm, type Push, type PushSender } from "../src/lib/fcm";
import { parseServiceAccount } from "../src/lib/google-access";
import { applyTestMigrations, env } from "./env";
import { call, stars, type TestUser } from "./helpers";

const db = createDb(env.DB);
const user = (name: string): TestUser => ({
  uid: `uid-${name}`,
  email: `${name}@kiit.ac.in`,
});
const [author, reader, other] = ["author", "reader", "other"].map(user);
const stranger = user("stranger");
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

const ok = (res: { status: number; problems: string[] }, status: number) => {
  expect(res.problems).toEqual([]);
  expect(res.status).toBe(status);
};
const register = async (who: TestUser, token: string) =>
  ok(await call(who, "put", "/v2/me/devices", { body: { token } }), 204);
const reply = async (who: TestUser, text = "thanks") => {
  const res = await call(who, "post", "/v2/reviews/{reviewId}/replies", {
    path: "/v2/reviews/r-1/replies",
    body: { text },
  });
  ok(res, 201);
  return (res.body as { id: string }).id;
};
const vote = async (who: TestUser, value: 1 | -1 | 0) =>
  ok(
    await call(who, value ? "put" : "delete", "/v2/reviews/{reviewId}/vote", {
      path: "/v2/reviews/r-1/vote",
      ...(value && { body: { value } }),
    }),
    200,
  );
const review = async (who: TestUser) =>
  call(who, "post", "/v2/reviews", {
    body: { facultyId: "f-1", criteria: stars(4), feedback: "good" },
  });
const preferences = (body: object) =>
  call(author, "patch", "/v2/me/notification-preferences", { body });

const jobs = () => db.select().from(notificationJobs);
const tokens = async () =>
  (await db.select().from(devices)).map(({ token }) => token).sort();

/** Sends everything due at `now` and returns it. */
async function deliver(now = later(61), moderated = false) {
  const sent: (Push & { token: string })[] = [];
  const send: PushSender = async (token, push) => {
    sent.push({ token, ...push });
    return true;
  };
  while (await notifyNext(db, send, { now, moderated }));
  return sent;
}

beforeAll(async () => {
  await applyTestMigrations();
});
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await db.delete(reviews);
  await db.delete(users);
  await db.delete(faculty);
  await db.insert(users).values(
    ["author", "reader", "other"].map((name) => ({
      id: name,
      universityId: "kiit",
      firebaseUid: `uid-${name}`,
      name,
      anonName: `Anon ${name}`,
      termsVersion: "1",
    })),
  );
  await db
    .insert(faculty)
    .values({ id: "f-1", universityId: "kiit", name: "Dr. Test" });
  await db.insert(reviews).values({
    id: "r-1",
    universityId: "kiit",
    userId: "author",
    facultyId: "f-1",
    rating: 4,
    status: "published",
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("devices", () => {
  it("registers once, moves to a new owner and unregisters", async () => {
    await register(author, "t-1");
    await register(author, "t-1");
    await register(reader, "t-1");
    expect(await db.select().from(devices)).toMatchObject([
      { token: "t-1", userId: "reader" },
    ]);

    const remove = (who: TestUser) =>
      call(who, "delete", "/v2/me/devices", { body: { token: "t-1" } });
    ok(await remove(author), 204);
    expect(await tokens()).toEqual(["t-1"]);
    ok(await remove(reader), 204);
    ok(await remove(reader), 204);
    expect(await tokens()).toEqual([]);
  });

  it("keeps the 10 newest per person", async () => {
    await register(reader, "theirs");
    for (let i = 0; i < 12; i++) await register(author, `t-${10 + i}`);
    expect(await tokens()).toEqual([
      ...Array.from({ length: 10 }, (_, i) => `t-${12 + i}`),
      "theirs",
    ]);
  });

  it("needs an account and a valid token", async () => {
    const put = (who: TestUser, token: string) =>
      call(who, "put", "/v2/me/devices", { body: { token } });
    ok(await put(stranger, "t"), 403);
    ok(await put(author, ""), 400);
    ok(await put(author, "x".repeat(4097)), 400);
  });
});

describe("preferences", () => {
  it("starts with everything on and changes only what is sent", async () => {
    const all = { replies: true, upvotes: true, bookmarks: true };
    const read = (who: TestUser) =>
      call(who, "get", "/v2/me/notification-preferences");
    expect(await read(author)).toMatchObject({ body: all, problems: [] });

    const changed = await preferences({ upvotes: false });
    ok(changed, 200);
    expect(changed.body).toEqual({ ...all, upvotes: false });
    expect((await read(author)).body).toEqual({ ...all, upvotes: false });
    expect((await read(reader)).body).toEqual(all);
  });

  it("rejects empty and unknown changes, and callers without an account", async () => {
    ok(await preferences({}), 400);
    ok(await preferences({ marketing: true }), 400);
    ok(await preferences({ replies: "no" }), 400);
    ok(await call(stranger, "get", "/v2/me/notification-preferences"), 404);
  });

  it.each([
    ["replies", () => reply(reader)],
    ["upvotes", () => vote(reader, 1)],
  ])("turning %s off stops ones already queued", async (name, act) => {
    await register(author, "t-1");
    await act();
    expect(await jobs()).toHaveLength(1);
    await preferences({ [name]: false });
    expect(await deliver()).toEqual([]);
    expect(await jobs()).toEqual([]);
  });
});

describe("replies", () => {
  beforeEach(() => register(author, "t-1"));

  it("notifies every phone, without the teacher or the text", async () => {
    await register(author, "t-2");
    await reply(reader, "secret words");
    expect(await deliver(new Date())).toEqual([]);

    const sent = await deliver(later(2));
    expect(sent.map(({ token }) => token).sort()).toEqual(["t-1", "t-2"]);
    expect(sent[0]).toMatchObject({
      title: "New reply",
      channel: "replies",
      data: { type: "reply", reviewId: "r-1", facultyId: "f-1" },
    });
    expect(JSON.stringify(sent)).not.toMatch(/secret|Dr\. Test|Anon/);
    expect(await deliver()).toEqual([]);
  });

  it("joins quick replies into one", async () => {
    await reply(reader);
    await reply(other);
    expect(await deliver()).toMatchObject([
      { body: "Your review has 2 new replies." },
    ]);
  });

  it("doesn't notify about one's own reply, or without a phone", async () => {
    await reply(author);
    expect(await jobs()).toEqual([]);
    await db.delete(devices);
    await reply(reader);
    expect(await jobs()).toEqual([]);
  });

  it("skips replies that are deleted, blocked or on a hidden review", async () => {
    const id = await reply(reader);
    await db.delete(replies).where(eq(replies.id, id));
    expect(await deliver()).toEqual([]);

    await reply(reader);
    await db.insert(blocks).values({
      universityId: "kiit",
      userId: "author",
      blockedUserId: "reader",
    });
    expect(await deliver()).toEqual([]);

    await reply(other);
    await db.update(reviews).set({ status: "hidden" });
    expect(await deliver()).toEqual([]);
  });

  it("waits for the AI check and stays silent when it hides the reply", async () => {
    await reply(reader);
    expect(await deliver(later(2), true)).toEqual([]);
    expect(await jobs()).toHaveLength(1);
    await moderateNext(db, async () => ({
      decision: "flag",
      category: "abuse",
    }));
    expect(await deliver(later(2), true)).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  it("sends once the check allows it, or after 10 minutes without one", async () => {
    await reply(reader);
    await moderateNext(db, async () => ({
      decision: "allow",
      category: "neutral",
    }));
    expect(await deliver(later(2), true)).toHaveLength(1);

    await reply(reader);
    expect(await deliver(later(9), true)).toEqual([]);
    expect(await deliver(later(11), true)).toHaveLength(1);
  });
});

describe("upvotes", () => {
  beforeEach(() => register(author, "t-1"));

  it("sends one an hour later with the total", async () => {
    await vote(reader, 1);
    await vote(other, 1);
    expect(await deliver(later(59))).toEqual([]);
    expect(await deliver()).toMatchObject([
      { body: "It now has 2 upvotes.", channel: "upvotes" },
    ]);
  });

  it("ignores downvotes, repeated votes and withdrawn votes", async () => {
    await vote(reader, -1);
    expect(await jobs()).toEqual([]);

    await vote(reader, 1);
    expect(await deliver()).toHaveLength(1);
    await vote(reader, 1);
    expect(await jobs()).toEqual([]);

    // The older vote stays old, even when repeated while a push is waiting.
    await db.update(votes).set({ updatedAt: "2026-01-01T10:00:00.000Z" });
    await vote(other, 1);
    await vote(reader, 1);
    await vote(other, 0);
    expect(await deliver()).toEqual([]);
  });
});

describe("saved teachers", () => {
  beforeEach(async () => {
    await register(reader, "t-reader");
    await register(other, "t-other");
    for (const userId of ["reader", "other"]) {
      await db
        .insert(bookmarks)
        .values({ universityId: "kiit", userId, facultyId: "f-1" });
    }
  });

  it("notifies everyone who saved the teacher, except the reviewer", async () => {
    ok(await review(other), 201);
    expect(await deliver()).toMatchObject([
      {
        token: "t-reader",
        title: "Dr. Test",
        body: "1 new review",
        data: { type: "bookmark", facultyId: "f-1" },
      },
    ]);
  });

  it("stays silent for a refused second review or a removed bookmark", async () => {
    ok(await review(author), 409);
    expect(await jobs()).toEqual([]);

    ok(await review(other), 201);
    await db.delete(bookmarks);
    expect(await deliver()).toEqual([]);
  });
});

describe("failures", () => {
  beforeEach(async () => {
    await register(author, "bad");
    await register(author, "good");
    await reply(reader);
  });
  const down = async () => {
    throw new Error("FCM answered 503 UNAVAILABLE");
  };

  it("deletes tokens that no longer work", async () => {
    await notifyNext(db, async (token) => token !== "bad", { now: later(2) });
    expect(await tokens()).toEqual(["good"]);
    expect(await jobs()).toEqual([]);
  });

  it("tries again later, keeping new activity in the same push", async () => {
    await notifyNext(db, down, { now: later(2) });
    expect(await tokens()).toEqual(["bad", "good"]);
    const [job] = await jobs();
    expect(job.attempts).toBe(1);
    expect(await deliver(later(2.5))).toEqual([]);

    await reply(other);
    const sent = await deliver(later(4));
    expect(sent).toHaveLength(2);
    expect(sent[0].body).toBe("Your review has 2 new replies.");
  });

  it("doesn't repeat a push one phone already has", async () => {
    await notifyNext(db, async (token) => (token === "good" ? true : down()), {
      now: later(2),
    });
    expect(await jobs()).toEqual([]);
  });

  it("gives up after a day", async () => {
    await dropStale(db, later(23 * 60));
    expect(await jobs()).toHaveLength(1);
    await dropStale(db, later(24 * 60 + 1));
    expect(await jobs()).toEqual([]);
  });

  it("removes queued pushes and phones with the account", async () => {
    ok(await call(author, "delete", "/v2/me"), 204);
    expect(await jobs()).toEqual([]);
    expect(await tokens()).toEqual([]);
  });
});

describe("FCM", () => {
  const push: Push = {
    title: "T",
    body: "B",
    channel: "replies",
    tag: "reply:r-1",
    data: { type: "reply" },
  };
  const failure = (status: number, error: object) =>
    Response.json({ error: { code: status, ...error } }, { status });

  async function setup(answer: () => Response) {
    const { privateKey, publicKey } = await generateKeyPair("RS256", {
      extractable: true,
    });
    const key = {
      project_id: "demo",
      client_email: "push@demo.test",
      private_key: await exportPKCS8(privateKey),
    };
    const fetchMock = vi.fn(async (url: string, _init: RequestInit) =>
      url === "https://oauth2.googleapis.com/token"
        ? Response.json({ access_token: "access", expires_in: 3600 })
        : answer(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const base64 = Buffer.from(JSON.stringify(key)).toString("base64");
    const send = createFcm(parseServiceAccount(base64));
    const signIns = () =>
      fetchMock.mock.calls.filter(([url]) => url.includes("oauth2"));
    return { send, fetchMock, signIns, publicKey };
  }

  it("signs in once and sends the message", async () => {
    const { send, fetchMock, signIns, publicKey } = await setup(() =>
      Response.json({ name: "x" }),
    );
    expect(await Promise.all([send("a", push), send("b", push)])).toEqual([
      true,
      true,
    ]);
    await send("c", push);
    expect(signIns()).toHaveLength(1);

    const assertion = (signIns()[0][1].body as URLSearchParams).get(
      "assertion",
    );
    const { payload } = await jwtVerify(assertion ?? "", publicKey, {
      issuer: "push@demo.test",
      audience: "https://oauth2.googleapis.com/token",
    });
    expect(payload.scope).toBe(
      "https://www.googleapis.com/auth/firebase.messaging",
    );

    const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
    expect(url).toBe(
      "https://fcm.googleapis.com/v1/projects/demo/messages:send",
    );
    expect(init?.headers).toMatchObject({ Authorization: "Bearer access" });
    expect(JSON.parse(init?.body as string)).toEqual({
      message: {
        token: "c",
        notification: { title: "T", body: "B" },
        data: { type: "reply" },
        android: {
          ttl: "86400s",
          notification: { channel_id: "replies", tag: "reply:r-1" },
        },
      },
    });
  });

  it("signs in again after an hour, a refusal or a failed sign-in", async () => {
    let status = 200;
    const { send, signIns, fetchMock } = await setup(
      () => new Response("{}", { status }),
    );
    fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));
    await expect(send("a", push)).rejects.toThrow("sign-in answered 500");
    await send("a", push);
    expect(signIns()).toHaveLength(2);

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 3_600_000);
    await send("a", push);
    expect(signIns()).toHaveLength(3);

    status = 401;
    await expect(send("a", push)).rejects.toThrow("401");
    status = 200;
    await send("a", push);
    expect(signIns()).toHaveLength(4);
  });

  it.each([
    [404, { details: [{ errorCode: "UNREGISTERED" }] }],
    [400, { message: "The registration token is not a valid one" }],
    [400, { details: [{ fieldViolations: [{ field: "message.token" }] }] }],
  ])("reports a dead token on %i", async (status, error) => {
    const { send } = await setup(() => failure(status, error));
    expect(await send("a", push)).toBe(false);
  });

  it.each([
    [400, { status: "INVALID_ARGUMENT", message: "Invalid data for a-token" }],
    [403, { details: [{ errorCode: "SENDER_ID_MISMATCH" }] }],
    [404, { status: "NOT_FOUND" }],
    [429, { details: [{ errorCode: "QUOTA_EXCEEDED" }] }],
    [503, { status: "UNAVAILABLE" }],
  ])("keeps the token on other errors (%i)", async (status, error) => {
    const { send } = await setup(() => failure(status, error));
    const sending = send("a-token", push);
    await expect(sending).rejects.toThrow(`FCM answered ${status}`);
    await expect(sending).rejects.not.toThrow("a-token");
  });

  it("doesn't repeat an unreadable key in the error", () => {
    const base64 = Buffer.from('{"private_key": hunter2').toString("base64");
    expect(() => parseServiceAccount(base64)).toThrow(/^It must be the base64/);
    expect(() => parseServiceAccount("e30=")).toThrow(/^It must be the base64/);
  });
});

import { eq } from "drizzle-orm";
import { exportPKCS8, generateKeyPair } from "jose";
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
import { faculty, firebaseDeletions, reviews, users } from "../src/db/schema";
import { deleteNextFirebaseUser } from "../src/jobs/firebase-deletions";
import {
  deleteAccount,
  deleteReviews,
  findByEmail,
} from "../src/lib/delete-account";
import { createFirebaseUserDeleter } from "../src/lib/firebase-users";
import { applyTestMigrations, env, fetchApp } from "./env";
import { call, stars, type TestUser } from "./helpers";

const db = createDb(env.DB);
const leaver: TestUser = { uid: "uid-leaver", email: "leaver@kiit.ac.in" };
const other: TestUser = { uid: "uid-other", email: "other@kiit.ac.in" };
const waiting = () => db.select().from(firebaseDeletions);
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

beforeAll(async () => {
  await applyTestMigrations();
  await db
    .insert(faculty)
    .values({ id: "f-1", universityId: "kiit", name: "F" });
});
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await db.delete(reviews);
  await db.delete(users);
  await db.delete(firebaseDeletions);
  for (const user of [leaver, other]) {
    expect((await call(user, "put", "/v2/me")).status).toBe(201);
    await call(user, "post", "/v2/me/terms", { body: { termsVersion: "1" } });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Firebase sign-in", () => {
  it("is deleted once, after the account", async () => {
    expect(await waiting()).toEqual([]);
    await call(leaver, "delete", "/v2/me");
    const deleteUser = vi.fn(async () => {});
    expect(await deleteNextFirebaseUser(db, deleteUser, later(1))).toBe(true);
    expect(await deleteNextFirebaseUser(db, deleteUser, later(1))).toBe(false);
    expect(deleteUser.mock.calls).toEqual([["uid-leaver"]]);
    expect(await waiting()).toEqual([]);
  });

  it("is tried again later when Google fails", async () => {
    await call(leaver, "delete", "/v2/me");
    const down = async () => {
      throw new Error("Firebase answered 403 PERMISSION_DENIED");
    };
    await deleteNextFirebaseUser(db, down, later(1));
    expect(await waiting()).toMatchObject([{ attempts: 1 }]);
    expect(await deleteNextFirebaseUser(db, down, later(1.5))).toBe(false);
    expect(await deleteNextFirebaseUser(db, async () => {}, later(3))).toBe(
      true,
    );
    expect(await waiting()).toEqual([]);
  });

  it("is kept when the student signs up again", async () => {
    await call(leaver, "delete", "/v2/me");
    expect((await call(leaver, "put", "/v2/me")).status).toBe(201);
    expect(await waiting()).toEqual([]);

    // Also if the row is still there.
    await db.insert(firebaseDeletions).values({ uid: leaver.uid });
    const deleteUser = vi.fn(async () => {});
    await deleteNextFirebaseUser(db, deleteUser, later(1));
    expect(deleteUser).not.toHaveBeenCalled();
    expect(await waiting()).toEqual([]);
  });

  it("asks Google to delete that user, and accepts one already gone", async () => {
    const { privateKey } = await generateKeyPair("RS256", {
      extractable: true,
    });
    let answer = () => Response.json({});
    const fetchMock = vi.fn(async (url: string, _init: RequestInit) =>
      url.includes("oauth2")
        ? Response.json({ access_token: "access", expires_in: 3600 })
        : answer(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const deleteUser = createFirebaseUserDeleter({
      project_id: "demo",
      client_email: "a@demo.test",
      private_key: await exportPKCS8(privateKey),
    });
    await deleteUser("uid-1");
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(
      "https://identitytoolkit.googleapis.com/v1/projects/demo/accounts:delete",
    );
    expect(init.headers).toMatchObject({ Authorization: "Bearer access" });
    expect(JSON.parse(init.body as string)).toEqual({ localId: "uid-1" });

    const fail = (status: number, error: object) => () =>
      Response.json({ error }, { status });
    answer = fail(400, { message: "USER_NOT_FOUND" });
    await deleteUser("uid-1");
    answer = fail(403, { status: "PERMISSION_DENIED", message: "uid-1" });
    await expect(deleteUser("uid-1")).rejects.toThrow(
      /^Firebase answered 403 PERMISSION_DENIED$/,
    );
  });
});

describe("requests by email", () => {
  const review = (user: TestUser, rating: number) =>
    call(user, "post", "/v2/reviews", {
      body: { facultyId: "f-1", criteria: stars(rating), feedback: "good" },
    });

  it("finds the account whatever the capitals", async () => {
    await review(leaver, 1);
    expect(await findByEmail(db, " Leaver@KIIT.ac.in ")).toMatchObject({
      userIds: [expect.any(String)],
      reviews: 1,
      replies: 0,
    });
    expect(await findByEmail(db, "nobody@kiit.ac.in")).toEqual({
      userIds: [],
      reviews: 0,
      replies: 0,
    });
  });

  it("can delete the reviews too, and corrects the ratings", async () => {
    await review(leaver, 1);
    await review(other, 5);
    const { userIds } = await findByEmail(db, leaver.email);
    await deleteReviews(db, userIds[0]);
    await deleteAccount(db, userIds[0]);
    expect(await db.select().from(reviews)).toHaveLength(1);
    const [row] = await db.select().from(faculty).where(eq(faculty.id, "f-1"));
    expect(row).toMatchObject({ avgRating: 5, totalRatings: 1 });
    expect((await findByEmail(db, leaver.email)).userIds).toEqual([]);
  });
});

describe("/delete-account", () => {
  it("explains deletion without signing in, as Google Play requires", async () => {
    const res = await fetchApp("https://api.test/delete-account");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    // Without it, Cloudflare replaces the email address.
    expect(res.headers.get("Cache-Control")).toContain("no-transform");
    const body = await res.text();
    for (const text of [
      "Kritique",
      "IoT Lab, KIIT",
      "mailto:iot.lab@kiit.ac.in?subject=Delete%20my%20Kritique%20account",
      "Delete Account",
      "What is deleted",
      "What is kept",
      "30 more days",
    ]) {
      expect(body).toContain(text);
    }
  });
});

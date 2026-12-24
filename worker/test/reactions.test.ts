import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  faculty,
  facultyReactions,
  universities,
  universityDomains,
} from "../src/db/schema";
import { applyTestMigrations, env } from "./env";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const student = (name: string, domain = "kiit.ac.in"): TestUser => ({
  uid: `uid-${name}`,
  email: `${name}@${domain}`,
});
const one = student("one");
const two = student("two");
const beta = student("beta", "beta.example");
const visitor = student("visitor");

const TEMPLATE = "/v2/faculty/{facultyId}/reactions";
const request = async (
  method: "get" | "put" | "delete",
  user: TestUser,
  id = "f-1",
  body?: unknown,
) => {
  const res = await call(user, method, TEMPLATE, {
    path: `/v2/faculty/${id}/reactions`,
    body,
  });
  expect(res.problems).toEqual([]);
  return res;
};
const react = (user: TestUser, type: string, id?: string) =>
  request("put", user, id, { type });
const stored = async () => {
  const [row] = await db
    .select({ likes: faculty.likes, dislikes: faculty.dislikes })
    .from(faculty)
    .where(eq(faculty.id, "f-1"));
  return row;
};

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
  await db.insert(faculty).values([
    { id: "f-1", universityId: "kiit", name: "One" },
    { id: "f-2", universityId: "kiit", name: "Two" },
  ]);
  for (const user of [one, two, beta]) await call(user, "put", "/v2/me");
});
beforeEach(async () => {
  await db.delete(facultyReactions);
  await db.update(faculty).set({ likes: 0, dislikes: 0 });
});

describe("faculty reactions", () => {
  it("sets, repeats, switches and removes a reaction", async () => {
    const like = { likes: 1, dislikes: 0, myReaction: "like" };
    expect((await react(one, "like")).body).toEqual(like);
    expect((await react(one, "like")).body).toEqual(like);
    expect((await request("get", one)).body).toEqual(like);

    expect((await react(one, "dislike")).body).toEqual({
      likes: 0,
      dislikes: 1,
      myReaction: "dislike",
    });

    expect((await request("delete", one)).status).toBe(204);
    expect((await request("delete", one)).status).toBe(204);
    expect((await request("get", one)).body).toEqual({
      likes: 0,
      dislikes: 0,
      myReaction: null,
    });
  });

  it("counts everyone but shows only the caller's own reaction", async () => {
    await Promise.all([react(one, "like"), react(two, "dislike")]);
    expect((await request("get", two)).body).toEqual({
      likes: 1,
      dislikes: 1,
      myReaction: "dislike",
    });
    await request("delete", two);
    expect(await stored()).toEqual({ likes: 1, dislikes: 0 });
    await react(one, "like", "f-2");
    expect(await stored()).toEqual({ likes: 1, dislikes: 0 });
  });

  it("answers 404 for unknown faculty and other universities", async () => {
    await react(one, "like");
    for (const [user, id] of [
      [one, "nobody"],
      [beta, "f-1"],
    ] as const) {
      expect((await request("get", user, id)).status).toBe(404);
      expect((await react(user, "like", id)).status).toBe(404);
      expect((await request("delete", user, id)).status).toBe(404);
    }
    expect(await stored()).toEqual({ likes: 1, dislikes: 0 });
  });

  it("rejects other reaction types", async () => {
    expect((await react(one, "love")).status).toBe(400);
    expect((await request("put", one, "f-1", {})).status).toBe(400);
  });

  it("lets someone without an account read but not react", async () => {
    await react(one, "like");
    expect((await request("get", visitor)).body).toEqual({
      likes: 1,
      dislikes: 0,
      myReaction: null,
    });
    expect((await react(visitor, "like")).status).toBe(404);
    expect((await request("delete", visitor)).status).toBe(204);
    expect(await stored()).toEqual({ likes: 1, dislikes: 0 });
  });
});

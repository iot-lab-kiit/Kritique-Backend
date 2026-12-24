import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { faculty, universities } from "../src/db/schema";
import { applyTestMigrations, env } from "./env";
import { call } from "./helpers";

const db = createDb(env.DB);
const reader = { uid: "uid-reader", email: "reader@kiit.ac.in" };

beforeAll(async () => {
  await applyTestMigrations();
  await db.insert(universities).values({
    id: "demo-beta",
    slug: "beta",
    name: "Beta University",
    shortName: "Beta",
    providers: ["google"],
  });
  const row = (
    id: string,
    name: string,
    department: string | null,
    bayesianRating: number,
    totalRatings: number,
  ) => ({
    id,
    universityId: "kiit",
    name,
    department,
    bayesianRating,
    totalRatings,
  });
  await db.insert(faculty).values([
    row("f-1", "Asha Rao", "Mathematics", 4.1, 2),
    row("f-2", "Ravi Asher", "Physics", 4.6, 1),
    row("f-3", "Dr. Asha Sen", "Physics", 4.1, 9),
    row("f-4", "Prasha 100% Real", null, 0, 0),
    {
      ...row("f-beta", "Asha Beta", "Physics", 5, 5),
      universityId: "demo-beta",
    },
  ]);
});

const search = async (query: Record<string, string>) => {
  const res = await call(reader, "get", "/v2/faculty/search", {
    path: `/v2/faculty/search?${new URLSearchParams(query)}`,
  });
  expect(res.problems).toEqual([]);
  const page = res.body as {
    items: { id: string }[];
    nextCursor: string | null;
  };
  return {
    ...res,
    ids: page.items?.map((item) => item.id),
    nextCursor: page.nextCursor,
  };
};

describe("searchFaculty", () => {
  it("matches partial names in the caller's university, best rated first", async () => {
    expect((await search({ q: "ASH" })).ids).toEqual([
      "f-2",
      "f-1",
      "f-3",
      "f-4",
    ]);
  });

  it("needs every word, in any order, in the name or department", async () => {
    expect((await search({ q: "rao  asha" })).ids).toEqual(["f-1"]);
    expect((await search({ q: "asha physics" })).ids).toEqual(["f-3"]);
    expect((await search({ q: "asha nobody" })).ids).toEqual([]);
  });

  it("treats wildcards and quotes as plain text", async () => {
    expect((await search({ q: "%" })).ids).toEqual(["f-4"]);
    expect((await search({ q: "_" })).ids).toEqual([]);
    expect((await search({ q: "\\" })).ids).toEqual([]);
    expect((await search({ q: "' or 1=1 --" })).ids).toEqual([]);
  });

  it("filters by department and sorts by review count", async () => {
    expect(
      (await search({ q: "ash", department: "Physics", sort: "reviews" })).ids,
    ).toEqual(["f-3", "f-2"]);
  });

  it.each(["rating", "reviews"])(
    "pages without gaps for sort=%s",
    async (sort) => {
      const all = (await search({ q: "ash", sort })).ids;
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await search({
          q: "ash",
          sort,
          limit: "1",
          ...(cursor && { cursor }),
        });
        seen.push(...page.ids);
        cursor = page.nextCursor;
      } while (cursor && seen.length < 10);
      expect(seen).toEqual(all);
    },
  );

  it("lists everyone without q, still filtered and sorted", async () => {
    expect((await search({})).ids).toEqual(["f-2", "f-1", "f-3", "f-4"]);
    expect(
      (await search({ department: "Physics", sort: "reviews" })).ids,
    ).toEqual(["f-3", "f-2"]);
    const { nextCursor } = await search({ limit: "3" });
    expect((await search({ cursor: nextCursor ?? "" })).ids).toEqual(["f-4"]);
  });

  it("rejects bad queries and another sort's cursor", async () => {
    expect((await search({ q: "   " })).status).toBe(400);
    expect((await search({ q: "a".repeat(101) })).status).toBe(400);
    expect((await search({ q: "ash", sort: "trending" })).status).toBe(400);
    const { nextCursor } = await search({ q: "ash", limit: "1" });
    expect(
      (await search({ q: "ash", sort: "reviews", cursor: nextCursor ?? "" }))
        .status,
    ).toBe(400);
  });
});

describe("misspelled names", () => {
  const names = {
    hassija: "Vikas Hassija",
    chatterjee: "Anirban Chatterjee",
    panigrahi: "Chinmoy Kumar Panigrahi",
    sahoo: "Biswajit Sahoo",
    sahu: "Debjyoti Sahu",
    mohanty: "Chandana Mohanty",
    li: "Li José",
  };

  beforeAll(async () => {
    await db.insert(faculty).values([
      ...Object.entries(names).map(([id, name]) => ({
        id,
        name,
        universityId: "kiit",
      })),
      { id: "beta-hassija", name: "Vikas Hassija", universityId: "demo-beta" },
    ]);
  });

  it.each([
    ["missing letter", "hasija", ["hassija"]],
    ["extra letter", "panigrahhi", ["panigrahi"]],
    ["wrong letter", "mohanti", ["mohanty"]],
    ["swapped letters", "hassjia", ["hassija"]],
    ["two mistakes in a long word", "chaterji", ["chatterjee"]],
    ["mistakes in both words", "vikash hasija", ["hassija"]],
    ["half-typed with a mistake", "panigrh", ["panigrahi"]],
    ["words in another order", "panigrahy chinmoy", ["panigrahi"]],
    ["another way to write the sound", "debjioti", ["sahu"]],
    ["accents", "jose", ["li"]],
    ["punctuation", "sahoo, biswajit", ["sahoo"]],
    ["department", "chinmoy phisics", []],
    ["a mistake in the department", "asher phisics", ["f-2"]],
  ])("%s: %s", async (_name, q, expected) => {
    expect((await search({ q })).ids).toEqual(expected);
  });

  it("prefers exact matches, and doesn't guess at short or unrelated words", async () => {
    expect((await search({ q: "sahu" })).ids).toEqual(["sahu"]);
    for (const q of ["lu", "rxo", "qwerty", "hassija qwerty", "?!"]) {
      expect((await search({ q })).ids).toEqual([]);
    }
  });

  it("applies the department filter and pages without gaps", async () => {
    expect((await search({ q: "ashaa", department: "Physics" })).ids).toEqual([
      "f-3",
    ]);
    const all = (await search({ q: "ashaa" })).ids;
    expect(all).toEqual(["f-1", "f-3"]);
    const first = await search({ q: "ashaa", limit: "1" });
    const cursor = first.nextCursor ?? "";
    const second = await search({ q: "ashaa", limit: "1", cursor });
    expect([...first.ids, ...second.ids]).toEqual(all);
    expect(second.nextCursor).toBeNull();
    expect((await search({ q: "ashaa", sort: "reviews", cursor })).status).toBe(
      400,
    );
  });
});

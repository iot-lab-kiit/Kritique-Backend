import { EJSON, ObjectId } from "bson";
import { beforeAll, describe, expect, it } from "vitest";
import {
  applyChunks,
  type Collections,
  chunk,
  literal,
  plan,
  verify,
  verifyDatabase,
} from "../scripts/migrate-from-mongo";
import { applyTestMigrations, env } from "./env";
import { call } from "./helpers";

const oid = (n: number) => new ObjectId(n.toString(16).padStart(24, "0"));
const [U1, U2, U3, UBAD, F1, F2, FBAD] = [1, 2, 3, 4, 11, 12, 13].map(oid);
const at = (day: number) => new Date(Date.UTC(2025, 0, day));
const hex = (id: ObjectId) => id.toHexString();

const input: Collections = {
  users: [
    {
      _id: U1,
      uid: "uid-1",
      name: "One",
      anon_name: "Quiet Finch",
      email: "One@KIIT.ac.in",
      photoUrl: "https://x.test/1.png",
      role: "user",
      bookmark: [hex(F1), hex(F1), "missing-faculty"],
      createdAt: at(1),
      updatedAt: at(1),
    },
    {
      _id: U2,
      uid: "uid-2",
      name: "Two",
      anon_name: "Brave Otter",
      email: null,
      photoUrl: "",
      role: "admin",
      bookmark: [],
      createdAt: at(2),
      updatedAt: at(2),
    },
    // Same Firebase uid as U1, created later: merges into U1.
    {
      _id: U3,
      uid: "uid-1",
      name: "One again",
      anon_name: "Loud Crow",
      bookmark: [hex(F2)],
      createdAt: at(3),
      updatedAt: at(3),
    },
    { _id: UBAD, name: "No uid", anon_name: "Lost Owl" },
  ],
  faculties: [
    // v1 counters are stale on purpose (drift report).
    {
      _id: F1,
      name: "Dr. Mehta",
      experience: 12,
      photoUrl: "",
      totalRatings: 5,
      avgRating: 4.9,
      createdAt: at(1),
      updatedAt: at(1),
    },
    {
      _id: F2,
      name: "Dr. O'Brien",
      experience: 3,
      totalRatings: 1,
      avgRating: 2,
      createdAt: at(1),
      updatedAt: at(1),
    },
    { _id: FBAD, experience: 1 },
  ],
  reviews: [
    {
      _id: oid(21),
      createdBy: U1,
      createdFor: F1,
      rating: 4.5,
      teachingRating: 5,
      behaviourRating: 4,
      marksRating: 9,
      feedback: "Great labs",
      status: "not validated",
      createdAt: at(5),
      updatedAt: at(6),
    },
    {
      _id: oid(22),
      createdBy: U2,
      createdFor: F1,
      rating: 3,
      feedback: "biatch of an exam",
      createdAt: at(5),
      updatedAt: at(5),
    },
    // U3 is merged into U1, so this is U1's review of F2: severe language.
    {
      _id: oid(23),
      createdBy: U3,
      createdFor: F2,
      rating: 2,
      feedback: "what a retard",
      createdAt: at(5),
      updatedAt: at(5),
    },
    // Older duplicate of review 21 (same user and faculty).
    {
      _id: oid(24),
      createdBy: U1,
      createdFor: F1,
      rating: 1,
      createdAt: at(2),
      updatedAt: at(2),
    },
    { _id: oid(25), createdBy: U2, createdFor: FBAD, rating: 4 },
    { _id: oid(26), createdBy: U2, createdFor: F2, rating: 7 },
  ],
  reviewvotes: [
    { _id: oid(31), review: oid(21), user: U2, type: "up", updatedAt: at(7) },
    { _id: oid(32), review: oid(21), user: U2, type: "down", updatedAt: at(8) },
    { _id: oid(33), review: oid(22), user: U1, type: "up", updatedAt: at(7) },
    { _id: oid(34), review: oid(24), user: U2, type: "up", updatedAt: at(7) },
  ],
  facultyreactions: [
    { _id: oid(41), faculty: F1, user: U1, type: "like", updatedAt: at(7) },
    { _id: oid(42), faculty: F1, user: U2, type: "dislike", updatedAt: at(7) },
    { _id: oid(43), faculty: F1, user: U3, type: "meh", updatedAt: at(7) },
  ],
};

const result = plan(input);
// Small chunks, so the test crosses several transactions.
const files = chunk(result.statements, 2_000).map((sql, i) => ({
  name: `${i + 1}.sql`,
  sql,
}));
const query = async <T>(sql: string) =>
  (await env.DB.execute(sql)).rows as unknown as T[];

beforeAll(async () => {
  await applyTestMigrations();
  await applyChunks(env.DB, files);
  await applyChunks(env.DB, files); // a re-run (e.g. after a failed chunk) changes nothing
});

describe("Mongo → libSQL migration", () => {
  it("reports what was migrated, merged, skipped and flagged", () => {
    const { report } = result;
    expect(report.migrated).toEqual({
      users: 2,
      faculty: 2,
      reviews: 3,
      votes: 2,
      faculty_reactions: 2,
      bookmarks: 2,
    });
    expect(report.mergedUsers).toEqual([
      { kept: hex(U1), merged: hex(U3), uid: "uid-1" },
    ]);
    expect(report.hiddenForLanguage).toEqual([hex(oid(23))]);
    expect(report.maskedForLanguage).toBe(1);
    expect(report.skipped.map((s) => s.reason).sort()).toEqual([
      "bookmark missing-faculty not migrated",
      "faculty not migrated",
      "missing _id or name",
      "missing _id, uid, name or anon_name",
      "older duplicate of the same user and faculty",
      "older duplicate of the same user and target",
      "rating outside 1-5",
      "unknown type meh",
      "user or target not migrated",
    ]);
    expect(report.v1FacultyDrift.map((d) => d.id).sort()).toEqual(
      [hex(F1), hex(F2)].sort(),
    );
  });

  it("passes its own verification against the database", async () => {
    expect(files.length).toBeGreaterThan(1);
    expect(await verifyDatabase(env.DB, result.expected)).toEqual([]);
    expect(
      verify(result.expected, { users: 2 }, [
        { id: hex(F1), total_ratings: 9, avg_rating: 1 },
      ]),
    ).toEqual(
      expect.arrayContaining([
        "faculty: expected 2 rows, found undefined",
        `faculty ${hex(F1)}: expected 2 ratings avg 3.75, found 9 avg 1`,
        `faculty ${hex(F2)}: missing`,
      ]),
    );
  });

  it("accepts an average stored on a rounding boundary (#120)", () => {
    // 32 ratings summing to 124 average exactly 3.875, which SQLite stores
    // as 3.88. JS float summation can give 3.8749999999999996 instead.
    const expected = {
      counts: {},
      faculty: { x: { totalRatings: 32, avgRating: 3.8749999999999996 } },
    };
    const stored = (avg: number) => [
      { id: "x", total_ratings: 32, avg_rating: avg },
    ];
    expect(verify(expected, {}, stored(3.88))).toEqual([]);
    expect(verify(expected, {}, stored(3.87))).toEqual([]);
    expect(verify(expected, {}, stored(3.86))).toEqual([
      "faculty x: expected 32 ratings avg 3.87, found 32 avg 3.86",
    ]);
  });

  it("rolls back a failing chunk as a whole", async () => {
    const before = await query<{ n: number }>(
      "SELECT count(*) AS n FROM faculty",
    );
    await expect(
      applyChunks(env.DB, [
        {
          name: "bad.sql",
          sql: "BEGIN;\nINSERT INTO faculty (id, university_id, name) VALUES ('rollback-test', 'kiit', 'X');\nINSERT INTO no_such_table VALUES (1);\nCOMMIT;\n",
        },
      ]),
    ).rejects.toThrow("bad.sql failed and was rolled back");
    expect(await query("SELECT count(*) AS n FROM faculty")).toEqual(before);
    // The connection is usable again afterwards.
    expect(await verifyDatabase(env.DB, result.expected)).toEqual([]);
  });

  it("keeps ids, timestamps, legacy ratings and derived counters", async () => {
    const [review] = await query<Record<string, unknown>>(
      `SELECT * FROM reviews WHERE id = ${literal(hex(oid(21)))}`,
    );
    expect(review).toMatchObject({
      user_id: hex(U1),
      faculty_id: hex(F1),
      rating: 4.5,
      legacy_teaching_rating: 5,
      legacy_behaviour_rating: 4,
      legacy_marks_rating: null,
      status: "published",
      upvotes: 0,
      downvotes: 1,
      created_at: "2025-01-05T00:00:00.000Z",
      updated_at: "2025-01-06T00:00:00.000Z",
    });
    const [f1] = await query<Record<string, unknown>>(
      `SELECT * FROM faculty WHERE id = ${literal(hex(F1))}`,
    );
    expect(f1).toMatchObject({
      total_ratings: 2,
      avg_rating: 3.75,
      likes: 1,
      dislikes: 1,
      photo_url: null,
      experience: 12,
    });
    const [f2] = await query<Record<string, unknown>>(
      `SELECT * FROM faculty WHERE id = ${literal(hex(F2))}`,
    );
    expect(f2).toMatchObject({
      name: "Dr. O'Brien",
      total_ratings: 0,
      avg_rating: 0,
    });
    const users = await query<Record<string, unknown>>(
      "SELECT id, email, role, photo_url FROM users ORDER BY id",
    );
    expect(users).toEqual([
      {
        id: hex(U1),
        email: "one@kiit.ac.in",
        role: "user",
        photo_url: "https://x.test/1.png",
      },
      { id: hex(U2), email: null, role: "admin", photo_url: null },
    ]);
  });

  it("serves migrated data through the v2 API", async () => {
    const one = { uid: "uid-1", email: "one@kiit.ac.in" };
    const me = await call(one, "get", "/v2/me");
    expect(me.problems).toEqual([]);
    expect(me.body).toMatchObject({ id: hex(U1), anonName: "Quiet Finch" });

    const two = { uid: "uid-2", email: "two@kiit.ac.in" };
    const reviews = await call(two, "get", "/v2/faculty/{facultyId}/reviews", {
      path: `/v2/faculty/${hex(F1)}/reviews`,
    });
    expect(reviews.problems).toEqual([]);
    expect(reviews.body).toMatchObject({
      items: [
        {
          id: hex(oid(22)),
          feedback: "biatch of an exam",
          isMine: true,
          upvotes: 1,
        },
        { id: hex(oid(21)), author: { anonName: "Quiet Finch" }, myVote: -1 },
      ],
    });
    const history = await call(one, "get", "/v2/me/reviews");
    expect(
      (history.body as { items: { status: string }[] }).items
        .map((r) => r.status)
        .sort(),
    ).toEqual(["hidden", "published"]);
  });

  it("reads mongoexport Extended JSON", () => {
    const line = `{"_id":{"$oid":"${hex(U1)}"},"createdAt":{"$date":"2025-01-01T00:00:00.000Z"},"rating":{"$numberDouble":"4.5"}}`;
    const doc = EJSON.parse(line, { relaxed: true }) as Record<string, unknown>;
    expect((doc._id as ObjectId).toHexString()).toBe(hex(U1));
    expect(doc.createdAt).toEqual(at(1));
    expect(doc.rating).toBe(4.5);
  });

  it("chunks SQL into transactions under the size limit", () => {
    const files = chunk(
      Array.from({ length: 50 }, () => ({ sql: "x".repeat(10_000) })),
      90_000,
    );
    expect(files.length).toBeGreaterThan(5);
    expect(Math.max(...files.map((f) => f.length))).toBeLessThan(100_000);
    for (const file of files) {
      expect(file.startsWith("BEGIN;\n")).toBe(true);
      expect(file.endsWith("COMMIT;\n")).toBe(true);
    }
    const lines = files.join("").split("\n").filter(Boolean);
    expect(lines.filter((line) => line.startsWith("x"))).toHaveLength(50);
  });
});

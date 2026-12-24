/**
 * Moves the v1 MongoDB data into the v2 libSQL database (#71, #103). See
 * docs/cutover.md for the full procedure.
 *
 *   bun scripts/migrate-from-mongo.ts plan   --in <export dir> --out <dir>
 *   bun scripts/migrate-from-mongo.ts apply  --out <dir> [--resume]
 *   bun scripts/migrate-from-mongo.ts verify --out <dir>
 *
 * `apply` and `verify` use DATABASE_URL (and DATABASE_AUTH_TOKEN for a remote
 * libSQL database), like the server.
 *
 * `plan` reads mongoexport output (users.json, faculties.json, reviews.json,
 * reviewvotes.json, facultyreactions.json; one Extended JSON document per
 * line) and writes chunked SQL plus a report. It never touches a database.
 * Every statement is an upsert and each chunk is one transaction, so a failed
 * chunk can be re-run with `apply --resume`.
 */
import type { Client } from "@libsql/client";
import { FACULTY_STATS } from "../src/db/faculty-stats";
import { checkText } from "../src/lib/profanity";

export const UNIVERSITY_ID = "kiit";

type Doc = Record<string, unknown>;
export type Collections = {
  users: Doc[];
  faculties: Doc[];
  reviews: Doc[];
  reviewvotes: Doc[];
  facultyreactions: Doc[];
};
type Value = string | number | null;
type Row = Record<string, Value>;

// mongoexport/EJSON values arrive as ObjectId or Date instances, or as plain
// strings and numbers; accept all of them.
function idOf(value: unknown): string | null {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object") {
    const hex = (value as { toHexString?: () => string }).toHexString?.();
    if (hex) return hex;
    const oid = (value as { $oid?: unknown }).$oid;
    if (typeof oid === "string" && oid) return oid;
  }
  return null;
}

function timeOf(value: unknown): string | null {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const url = (value: unknown) =>
  typeof value === "string" && /^https?:\/\//.test(value) ? value : null;
const score = (value: unknown, min = 1) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= 5
    ? value
    : null;

export function literal(value: Value) {
  if (value === null) return "NULL";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  return `'${value.replaceAll("\u0000", "").replaceAll("'", "''")}'`;
}

function upsert(table: string, row: Row, key: string[]) {
  const columns = Object.keys(row);
  const updates = columns.filter((column) => !key.includes(column));
  return `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns
    .map((column) => literal(row[column]))
    .join(", ")}) ON CONFLICT (${key.join(", ")}) DO ${
    updates.length
      ? `UPDATE SET ${updates.map((c) => `${c} = excluded.${c}`).join(", ")}`
      : "NOTHING"
  };`;
}

const timestamps = (doc: Doc) => {
  const createdAt = timeOf(doc.createdAt);
  const updatedAt = timeOf(doc.updatedAt) ?? createdAt;
  return {
    ...(createdAt && { created_at: createdAt }),
    ...(updatedAt && { updated_at: updatedAt }),
  };
};

// Keeps the most recently updated document per key.
function latestBy<T>(
  items: T[],
  key: (item: T) => string,
  time: (item: T) => string,
) {
  const kept = new Map<string, T>();
  const dropped: T[] = [];
  for (const item of items) {
    const current = kept.get(key(item));
    if (!current) kept.set(key(item), item);
    else if (time(item) > time(current)) {
      dropped.push(current);
      kept.set(key(item), item);
    } else dropped.push(item);
  }
  return { kept: [...kept.values()], dropped };
}

export type Report = {
  source: Record<keyof Collections, number>;
  migrated: Record<string, number>;
  skipped: { collection: string; id: string | null; reason: string }[];
  mergedUsers: { kept: string; merged: string; uid: string }[];
  hiddenForLanguage: string[];
  maskedForLanguage: number;
  // v1's own counters next to the same numbers recomputed from v1's review
  // documents. A difference is drift that already existed in v1.
  v1FacultyDrift: {
    id: string;
    stored: { totalRatings: number; avgRating: number };
    fromReviews: { totalRatings: number; avgRating: number };
  }[];
};

// avgRating is the exact mean. The database stores it rounded to 2 decimals.
export type Expected = {
  counts: Record<string, number>;
  faculty: Record<string, { totalRatings: number; avgRating: number }>;
};

// The stored average is round(mean, 2), so it can sit up to 0.005 from the
// mean. The epsilon absorbs float summation error: SQLite sums ratings exactly
// while JS may land at 3.8749999999999996 for a true 3.875 (#120).
const AVG_TOLERANCE = 0.005 + 1e-6;

const round2 = (value: number) => Math.round(value * 100) / 100;

export function plan(input: Collections) {
  const report: Report = {
    source: Object.fromEntries(
      Object.entries(input).map(([name, docs]) => [name, docs.length]),
    ) as Report["source"],
    migrated: {},
    skipped: [],
    mergedUsers: [],
    hiddenForLanguage: [],
    maskedForLanguage: 0,
    v1FacultyDrift: [],
  };
  const skip = (collection: string, doc: Doc, reason: string) =>
    report.skipped.push({ collection, id: idOf(doc._id), reason });
  const statements: { table: string; sql: string }[] = [];
  const emit = (table: string, row: Row, key: string[]) =>
    statements.push({ table, sql: upsert(table, row, key) });

  // Users. v1 doesn't enforce a unique Firebase uid; v2 does. Duplicates
  // merge into the earliest account and their content follows.
  const userIds = new Map<string, string>();
  const byUid = new Map<string, Doc>();
  const users = [...input.users].sort((a, b) =>
    (timeOf(a.createdAt) ?? "").localeCompare(timeOf(b.createdAt) ?? ""),
  );
  for (const doc of users) {
    const id = idOf(doc._id);
    const uid = text(doc.uid);
    const name = text(doc.name);
    const anonName = text(doc.anon_name);
    if (!id || !uid || !name || !anonName) {
      skip("users", doc, "missing _id, uid, name or anon_name");
      continue;
    }
    const first = byUid.get(uid);
    if (first) {
      const kept = idOf(first._id) as string;
      userIds.set(id, kept);
      report.mergedUsers.push({ kept, merged: id, uid });
      continue;
    }
    byUid.set(uid, doc);
    userIds.set(id, id);
    emit(
      "users",
      {
        id,
        university_id: UNIVERSITY_ID,
        firebase_uid: uid,
        name,
        anon_name: anonName,
        email: text(doc.email)?.toLowerCase() ?? null,
        photo_url: url(doc.photoUrl),
        role: doc.role === "admin" ? "admin" : "user",
        ...timestamps(doc),
      },
      ["id"],
    );
  }

  // Faculty. Aggregates are recomputed from the migrated reviews below.
  const facultyIds = new Set<string>();
  for (const doc of input.faculties) {
    const id = idOf(doc._id);
    const name = text(doc.name);
    if (!id || !name) {
      skip("faculties", doc, "missing _id or name");
      continue;
    }
    facultyIds.add(id);
    const experience =
      typeof doc.experience === "number" && doc.experience >= 0
        ? doc.experience
        : null;
    emit(
      "faculty",
      {
        id,
        university_id: UNIVERSITY_ID,
        name,
        department: null,
        photo_url: url(doc.photoUrl),
        experience,
        ...timestamps(doc),
      },
      ["id"],
    );
  }

  // Reviews. v1 serves every review whatever its status, so they stay
  // visible (published) unless the v2 filter finds severe language.
  type Review = {
    doc: Doc;
    id: string;
    userId: string;
    facultyId: string;
    time: string;
  };
  const candidates: Review[] = [];
  for (const doc of input.reviews) {
    const id = idOf(doc._id);
    const userId = userIds.get(idOf(doc.createdBy) ?? "");
    const facultyId = idOf(doc.createdFor);
    if (!id) skip("reviews", doc, "missing _id");
    else if (!userId) skip("reviews", doc, "author not migrated");
    else if (!facultyId || !facultyIds.has(facultyId)) {
      skip("reviews", doc, "faculty not migrated");
    } else if (score(doc.rating) === null) {
      skip("reviews", doc, "rating outside 1-5");
    } else {
      candidates.push({
        doc,
        id,
        userId,
        facultyId,
        time: timeOf(doc.updatedAt) ?? timeOf(doc.createdAt) ?? "",
      });
    }
  }
  const unique = latestBy(
    candidates,
    (review) => `${review.userId}|${review.facultyId}`,
    (review) => review.time,
  );
  for (const review of unique.dropped) {
    skip("reviews", review.doc, "older duplicate of the same user and faculty");
  }
  const reviewIds = new Set<string>();
  for (const { doc, id, userId, facultyId } of unique.kept) {
    const feedback = text(doc.feedback);
    const check = feedback ? checkText(feedback, UNIVERSITY_ID) : null;
    if (check?.action === "reject") report.hiddenForLanguage.push(id);
    if (check?.action === "mask") report.maskedForLanguage++;
    reviewIds.add(id);
    emit(
      "reviews",
      {
        id,
        university_id: UNIVERSITY_ID,
        user_id: userId,
        faculty_id: facultyId,
        rating: doc.rating as number,
        feedback,
        masked_feedback: check?.action === "mask" ? check.masked : null,
        legacy_teaching_rating: score(doc.teachingRating),
        legacy_behaviour_rating: score(doc.behaviourRating),
        legacy_marks_rating: score(doc.marksRating),
        status: check?.action === "reject" ? "hidden" : "published",
        ...timestamps(doc),
      },
      ["id"],
    );
  }

  // Votes and reactions: one per user and target, latest wins.
  const pairs = (
    collection: "reviewvotes" | "facultyreactions",
    targetField: string,
    targets: Set<string>,
    values: Record<string, Value>,
  ) => {
    const valid: {
      doc: Doc;
      userId: string;
      targetId: string;
      value: Value;
    }[] = [];
    for (const doc of input[collection]) {
      const userId = userIds.get(idOf(doc.user) ?? "");
      const targetId = idOf(doc[targetField]);
      const value = Object.hasOwn(values, String(doc.type))
        ? values[String(doc.type)]
        : undefined;
      if (!userId || !targetId || !targets.has(targetId)) {
        skip(collection, doc, "user or target not migrated");
      } else if (value === undefined) {
        skip(collection, doc, `unknown type ${String(doc.type)}`);
      } else valid.push({ doc, userId, targetId, value });
    }
    const result = latestBy(
      valid,
      (item) => `${item.userId}|${item.targetId}`,
      (item) => timeOf(item.doc.updatedAt) ?? "",
    );
    for (const item of result.dropped) {
      skip(collection, item.doc, "older duplicate of the same user and target");
    }
    return result.kept;
  };

  for (const vote of pairs("reviewvotes", "review", reviewIds, {
    up: 1,
    down: -1,
  })) {
    emit(
      "votes",
      {
        university_id: UNIVERSITY_ID,
        user_id: vote.userId,
        review_id: vote.targetId,
        value: vote.value,
        ...timestamps(vote.doc),
      },
      ["user_id", "review_id"],
    );
  }
  for (const reaction of pairs("facultyreactions", "faculty", facultyIds, {
    like: "like",
    dislike: "dislike",
  })) {
    emit(
      "faculty_reactions",
      {
        university_id: UNIVERSITY_ID,
        user_id: reaction.userId,
        faculty_id: reaction.targetId,
        type: reaction.value,
        ...timestamps(reaction.doc),
      },
      ["user_id", "faculty_id"],
    );
  }

  // Bookmarks were faculty id strings on the user, with no time recorded.
  const bookmarks = new Set<string>();
  for (const doc of input.users) {
    const userId = userIds.get(idOf(doc._id) ?? "");
    const list = Array.isArray(doc.bookmark) ? doc.bookmark : [];
    for (const entry of list) {
      const facultyId = idOf(entry);
      if (!userId || !facultyId || !facultyIds.has(facultyId)) {
        skip("users.bookmark", doc, `bookmark ${String(entry)} not migrated`);
        continue;
      }
      const key = `${userId}|${facultyId}`;
      if (bookmarks.has(key)) continue;
      bookmarks.add(key);
      emit(
        "bookmarks",
        {
          university_id: UNIVERSITY_ID,
          user_id: userId,
          faculty_id: facultyId,
        },
        ["user_id", "faculty_id"],
      );
    }
  }

  // Counters are derived from the rows, never copied from v1. Faculty stats
  // run twice: the Bayesian prior reads other faculty's final averages.
  const university = `university_id = ${literal(UNIVERSITY_ID)}`;
  statements.push(
    {
      table: "derived",
      sql: `UPDATE reviews SET
  upvotes = (select count(*) from votes v where v.review_id = reviews.id and v.value = 1),
  downvotes = (select count(*) from votes v where v.review_id = reviews.id and v.value = -1)
  WHERE ${university};`,
    },
    {
      table: "derived",
      sql: `UPDATE faculty SET
  likes = (select count(*) from faculty_reactions x where x.faculty_id = faculty.id and x.type = 'like'),
  dislikes = (select count(*) from faculty_reactions x where x.faculty_id = faculty.id and x.type = 'dislike')
  WHERE ${university};`,
    },
  );
  const stats = `UPDATE faculty SET ${Object.entries(FACULTY_STATS)
    .map(([column, expression]) => `${column} = ${expression}`)
    .join(",\n  ")}\n  WHERE ${university};`;
  statements.push(
    { table: "derived", sql: stats },
    { table: "derived", sql: stats },
  );

  // What the database must contain afterwards, computed independently in JS.
  const count = (table: string) =>
    statements.filter((statement) => statement.table === table).length;
  for (const table of [
    "users",
    "faculty",
    "reviews",
    "votes",
    "faculty_reactions",
    "bookmarks",
  ]) {
    report.migrated[table] = count(table);
  }
  const hidden = new Set(report.hiddenForLanguage);
  const expected: Expected = { counts: { ...report.migrated }, faculty: {} };
  for (const id of facultyIds) {
    const ratings = unique.kept
      .filter((review) => review.facultyId === id && !hidden.has(review.id))
      .map((review) => review.doc.rating as number);
    expected.faculty[id] = {
      totalRatings: ratings.length,
      avgRating: ratings.length
        ? ratings.reduce((a, b) => a + b, 0) / ratings.length
        : 0,
    };
  }

  for (const doc of input.faculties) {
    const id = idOf(doc._id);
    if (!id || !facultyIds.has(id)) continue;
    const ratings = input.reviews
      .filter((review) => idOf(review.createdFor) === id)
      .map((review) => review.rating)
      .filter((rating): rating is number => typeof rating === "number");
    const fromReviews = {
      totalRatings: ratings.length,
      avgRating: ratings.length
        ? round2(ratings.reduce((a, b) => a + b, 0) / ratings.length)
        : 0,
    };
    const stored = {
      totalRatings: Number(doc.totalRatings ?? 0),
      avgRating: round2(Number(doc.avgRating ?? 0)),
    };
    if (
      stored.totalRatings !== fromReviews.totalRatings ||
      stored.avgRating !== fromReviews.avgRating
    ) {
      report.v1FacultyDrift.push({ id, stored, fromReviews });
    }
  }

  return { statements, report, expected };
}

// Splits SQL into files, each one transaction. The files are plain SQLite
// scripts, so `sqlite3 kritique.db < 0001.sql` works too.
export function chunk(statements: { sql: string }[], maxBytes = 1_000_000) {
  const files: string[][] = [[]];
  let size = 0;
  for (const { sql } of statements) {
    if (size + sql.length > maxBytes && files[files.length - 1].length) {
      files.push([]);
      size = 0;
    }
    files[files.length - 1].push(sql);
    size += sql.length + 1;
  }
  return files.map((file) => `BEGIN;\n${file.join("\n")}\nCOMMIT;\n`);
}

// Runs chunk files in order. A failing chunk rolls back on its own; the
// chunks before it stay applied, and a re-run upserts them again harmlessly.
export async function applyChunks(
  client: Client,
  files: { name: string; sql: string }[],
  log: (line: string) => void = () => {},
) {
  for (const { name, sql } of files) {
    log(`Applying ${name} ...`);
    try {
      await client.executeMultiple(sql);
    } catch (error) {
      // In case the driver left this chunk's transaction open (the local
      // driver already rolls it back; this is a no-op then).
      await client.execute("ROLLBACK").catch(() => {});
      throw new Error(
        `${name} failed and was rolled back: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
}

// One row of counts, as scalar subqueries.
const COUNTED = [
  "users",
  "faculty",
  "reviews",
  "votes",
  "faculty_reactions",
  "bookmarks",
];
export const VERIFY_SQL = {
  counts: `SELECT ${COUNTED.map((t) => `(SELECT count(*) FROM ${t}) AS ${t}`).join(", ")};`,
  faculty: `SELECT id, total_ratings, avg_rating FROM faculty WHERE university_id = ${literal(UNIVERSITY_ID)};`,
};

// Compares the database's contents with `expected`; returns human-readable
// mismatches.
export function verify(
  expected: Expected,
  counts: Record<string, number>,
  faculty: { id: string; total_ratings: number; avg_rating: number }[],
) {
  const problems: string[] = [];
  for (const [name, n] of Object.entries(expected.counts)) {
    const actual = counts[name];
    if (actual !== n)
      problems.push(`${name}: expected ${n} rows, found ${actual}`);
  }
  const rows = new Map(faculty.map((row) => [row.id, row]));
  for (const [id, want] of Object.entries(expected.faculty)) {
    const row = rows.get(id);
    if (!row) problems.push(`faculty ${id}: missing`);
    else if (
      row.total_ratings !== want.totalRatings ||
      Math.abs(row.avg_rating - want.avgRating) > AVG_TOLERANCE
    ) {
      problems.push(
        `faculty ${id}: expected ${want.totalRatings} ratings avg ${round2(want.avgRating)}, found ${row.total_ratings} avg ${row.avg_rating}`,
      );
    }
  }
  return problems;
}

/** Reads what `verify` compares from a database. */
export async function verifyDatabase(client: Client, expected: Expected) {
  const counts = (await client.execute(VERIFY_SQL.counts)).rows[0];
  const faculty = (await client.execute(VERIFY_SQL.faculty)).rows;
  return verify(
    expected,
    counts as unknown as Record<string, number>,
    faculty as unknown as Parameters<typeof verify>[2],
  );
}

async function main(argv: string[]) {
  const { readFile, writeFile, mkdir, readdir } = await import(
    "node:fs/promises"
  );
  const { join } = await import("node:path");
  const { EJSON } = await import("bson");
  const { databaseUrl } = await import("../src/config");
  const { openDatabase } = await import("../src/db/client");

  const [command] = argv;
  const option = (name: string) => {
    const index = argv.indexOf(`--${name}`);
    const value = index >= 0 ? argv[index + 1] : undefined;
    if (!value) throw new Error(`--${name} is required`);
    return value;
  };
  const out = option("out");

  // The target is whatever the server would use. The URL carries no secret
  // (the token is separate), so it's safe to print.
  const target = async () => {
    const url = databaseUrl(process.env);
    console.log(`Database: ${url}`);
    return {
      url,
      client: await openDatabase(url, process.env.DATABASE_AUTH_TOKEN),
    };
  };

  if (command === "plan") {
    const dir = option("in");
    const read = async (name: keyof Collections) => {
      const raw = await readFile(join(dir, `${name}.json`), "utf8").catch(
        () => "",
      );
      return raw
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => EJSON.parse(line, { relaxed: true }) as Doc);
    };
    const input: Collections = {
      users: await read("users"),
      faculties: await read("faculties"),
      reviews: await read("reviews"),
      reviewvotes: await read("reviewvotes"),
      facultyreactions: await read("facultyreactions"),
    };
    const { statements, report, expected } = plan(input);
    await mkdir(join(out, "sql"), { recursive: true });
    const files = chunk(statements);
    await Promise.all(
      files.map((sql, i) =>
        writeFile(
          join(out, "sql", `${String(i + 1).padStart(4, "0")}.sql`),
          sql,
        ),
      ),
    );
    await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
    await writeFile(join(out, "expected.json"), JSON.stringify(expected));
    console.log(
      `Wrote ${files.length} SQL files. Source ${JSON.stringify(report.source)}; migrated ${JSON.stringify(report.migrated)}; skipped ${report.skipped.length}; merged users ${report.mergedUsers.length}; hidden for language ${report.hiddenForLanguage.length}; v1 faculty drift ${report.v1FacultyDrift.length}. Details in report.json.`,
    );
  } else if (command === "apply") {
    const names = (await readdir(join(out, "sql")))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const { client } = await target();
    try {
      // Upserts overwrite rows with the same id. On a database that already
      // has accounts (a live v2, or a previous run) that could revert edits,
      // so it needs an explicit --resume.
      const users = Number(
        (await client.execute("SELECT count(*) AS n FROM users")).rows[0].n,
      );
      if (users > 0 && !argv.includes("--resume")) {
        throw new Error(
          `The database already has ${users} users. Pass --resume only to finish an interrupted apply of this same plan.`,
        );
      }
      const files = await Promise.all(
        names.map(async (name) => ({
          name,
          sql: await readFile(join(out, "sql", name), "utf8"),
        })),
      );
      await applyChunks(client, files, console.log);
    } finally {
      client.close();
    }
    console.log(`Applied ${names.length} files. Run verify next.`);
  } else if (command === "verify") {
    const expected = JSON.parse(
      await readFile(join(out, "expected.json"), "utf8"),
    );
    const { url, client } = await target();
    const problems = await verifyDatabase(client, expected).finally(() =>
      client.close(),
    );
    const lines = [
      `# Migration verification (${url}, ${new Date().toISOString()})`,
      "",
      problems.length
        ? "**FAILED**"
        : "**PASSED**: row counts and every faculty's total and average match.",
      ...problems.map((problem) => `- ${problem}`),
    ];
    const stamp = new Date().toISOString().replaceAll(":", "-");
    await writeFile(
      join(out, `verification-${stamp}.md`),
      `${lines.join("\n")}\n`,
    );
    console.log(lines.join("\n"));
    if (problems.length) process.exit(1);
  } else {
    throw new Error("Usage: plan | apply | verify (see the header comment)");
  }
}

if ((import.meta as { main?: boolean }).main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

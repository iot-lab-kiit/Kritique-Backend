import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import {
  faculty,
  facultySuggestions,
  universities,
  universityDomains,
  users,
} from "../src/db/schema";
import { nameKey } from "../src/routes/faculty-suggestions";
import { applyTestMigrations, env } from "./env";
import { call, type TestUser } from "./helpers";

const db = createDb(env.DB);
const user = (name: string, domain = "kiit.ac.in"): TestUser => ({
  uid: `uid-${name}`,
  email: `${name}@${domain}`,
});
const student = user("student");
const other = user("other");
const admin = user("admin");
const betaAdmin = user("beta", "beta.example");
const LIST = "/v2/admin/faculty-suggestions";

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
  const row = (
    name: string,
    role: "user" | "admin",
    universityId = "kiit",
  ) => ({
    id: `user-${name}`,
    universityId,
    firebaseUid: `uid-${name}`,
    name,
    anonName: `Anon ${name}`,
    role,
  });
  await db
    .insert(users)
    .values([
      row("student", "user"),
      row("other", "user"),
      row("admin", "admin"),
      row("beta", "admin", "demo-beta"),
    ]);
});
beforeEach(async () => {
  await db.delete(facultySuggestions);
  await db.delete(faculty);
  await db
    .insert(faculty)
    .values({ id: "f-1", universityId: "kiit", name: "Dr. Zintala Qorvane" });
});

const suggest = async (name: string, as = student, department?: string) => {
  const res = await call(as, "post", "/v2/faculty-suggestions", {
    body: { name, ...(department && { department }) },
  });
  expect(res.problems).toEqual([]);
  return { ...res, id: (res.body as { id: string }).id };
};
const list = async (as = admin, query = "") => {
  const res = await call(as, "get", LIST, { path: `${LIST}${query}` });
  expect(res.problems).toEqual([]);
  return {
    ...res,
    page: res.body as {
      items: Record<string, unknown>[];
      nextCursor: string | null;
    },
  };
};
const decide = async (
  action: "approve" | "reject",
  id: string,
  as = admin,
  body?: unknown,
) => {
  const res = await call(as, "post", `${LIST}/{suggestionId}/${action}`, {
    path: `${LIST}/${id}/${action}`,
    body,
  });
  expect(res.problems).toEqual([]);
  return res;
};
const code = (res: { body: unknown }) =>
  (res.body as { error: { code: string } }).error.code;

describe("nameKey", () => {
  it.each([
    ["Dr. A. Kumar", "a kumar"],
    ["Prof.(Dr.) A.  KUMAR", "a kumar"],
    ["Drishti Mishra", "drishti mishra"],
    ["Dr.", ""],
    ["डॉ. आशा", "डॉ आशा"],
  ])("%s", (name, key) => {
    expect(nameKey(name)).toBe(key);
  });
});

describe("suggestFaculty", () => {
  it("stores a pending suggestion without touching the list", async () => {
    const res = await suggest("Mr. Velka Druin", student, "Physics");
    expect(res.status).toBe(201);
    const [row] = await db.select().from(facultySuggestions);
    expect(row).toMatchObject({
      id: res.id,
      universityId: "kiit",
      name: "Mr. Velka Druin",
      department: "Physics",
      status: "pending",
    });
    expect(await db.select().from(faculty)).toHaveLength(1);
  });

  it("refuses someone already listed or already suggested", async () => {
    const listed = await suggest("prof zintala  qorvane");
    expect([listed.status, code(listed)]).toEqual([409, "FACULTY_EXISTS"]);

    await suggest("Velka Druin");
    const again = await suggest("Dr. VELKA DRUIN", other);
    expect([again.status, code(again)]).toEqual([409, "ALREADY_SUGGESTED"]);
  });

  it("keeps universities apart", async () => {
    await suggest("Velka Druin");
    expect((await suggest("Velka Druin", betaAdmin)).status).toBe(201);
    expect((await suggest("Zintala Qorvane", betaAdmin)).status).toBe(201);
  });

  it("accepts one of several simultaneous duplicates", async () => {
    const results = await Promise.all(
      [student, other, admin].map((as) => suggest("Velka Druin", as)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it("validates the name", async () => {
    for (const name of [" ", "Dr.", "12345", "x".repeat(101)]) {
      expect((await suggest(name)).status).toBe(400);
    }
  });

  it("refuses severe language only", async () => {
    const severe = await suggest("rape");
    expect([severe.status, code(severe)]).toEqual([422, "CONTENT_REJECTED"]);
    expect((await suggest("Dalla Lana")).status).toBe(201);
  });

  it("allows five in 24 hours", async () => {
    for (const n of ["a", "b", "c", "d", "e"]) {
      expect((await suggest(`Velka ${n}`)).status).toBe(201);
    }
    const sixth = await suggest("Velka f");
    expect(sixth.status).toBe(429);
    const wait = Number(sixth.headers.get("Retry-After"));
    expect(wait).toBeGreaterThan(86_000);
    expect(wait).toBeLessThanOrEqual(86_400);
    expect((await suggest("Velka f", other)).status).toBe(201);

    await db
      .update(facultySuggestions)
      .set({ createdAt: new Date(Date.now() - 86_400_000).toISOString() })
      .where(eq(facultySuggestions.name, "Velka a"));
    expect((await suggest("Velka g")).status).toBe(201);
  });

  it("needs an account", async () => {
    expect((await suggest("Velka Druin", user("nobody"))).status).toBe(404);
  });
});

describe("admin", () => {
  it("is closed to students and people without an account", async () => {
    const { id } = await suggest("Velka Druin");
    for (const as of [student, user("nobody")]) {
      expect((await list(as)).status).toBe(403);
      expect((await decide("approve", id, as)).status).toBe(403);
      expect((await decide("reject", id, as)).status).toBe(403);
    }
    expect(await db.select().from(faculty)).toHaveLength(1);
  });

  it("lists by status in pages, without the author", async () => {
    const ids = [];
    for (const n of ["a", "b", "c"]) ids.push((await suggest(`Velka ${n}`)).id);
    await decide("reject", ids[1]);

    const first = await list(admin, "?limit=1");
    expect(first.page.items.map((i) => i.id)).toEqual([ids[0]]);
    expect(Object.keys(first.page.items[0]).sort()).toEqual([
      "createdAt",
      "decidedAt",
      "department",
      "facultyId",
      "id",
      "name",
      "status",
    ]);
    const second = await list(
      admin,
      `?limit=1&cursor=${first.page.nextCursor}`,
    );
    expect(second.page.items.map((i) => i.id)).toEqual([ids[2]]);
    expect(second.page.nextCursor).toBeNull();

    const rejected = await list(admin, "?status=rejected");
    expect(rejected.page.items.map((i) => i.id)).toEqual([ids[1]]);
    const mixed = `?status=rejected&cursor=${first.page.nextCursor}`;
    expect((await list(admin, mixed)).status).toBe(400);
  });

  it("adds an approved suggestion to the right university", async () => {
    const { id } = await suggest("Velka Druin", student, "Physics");
    const res = await decide("approve", id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: "Velka Druin",
      department: "Physics",
    });

    const facultyId = (res.body as { id: string }).id;
    const [added] = await db
      .select()
      .from(faculty)
      .where(eq(faculty.id, facultyId));
    expect(added.universityId).toBe("kiit");
    const [row] = await db.select().from(facultySuggestions);
    expect(row).toMatchObject({
      status: "approved",
      facultyId,
      decidedBy: "user-admin",
    });
    expect(row.decidedAt).toMatch(/Z$/);
  });

  it("applies corrections and checks them for duplicates", async () => {
    const { id } = await suggest("velka druin");
    const taken = await decide("approve", id, admin, {
      name: "Zintala Qorvane",
    });
    expect([taken.status, code(taken)]).toEqual([409, "FACULTY_EXISTS"]);
    const fixed = await decide("approve", id, admin, {
      name: "Velka Druin",
      department: "Law",
    });
    expect(fixed.body).toMatchObject({
      name: "Velka Druin",
      department: "Law",
    });
  });

  it("decides once, even when two admins act together", async () => {
    const { id } = await suggest("Velka Druin");
    const results = await Promise.all([
      decide("approve", id),
      decide("approve", id),
      decide("reject", id),
    ]);
    expect(results.filter((r) => r.status < 300)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    const [row] = await db.select().from(facultySuggestions);
    expect(await db.select().from(faculty)).toHaveLength(
      row.status === "approved" ? 2 : 1,
    );
    expect((await decide("reject", id)).status).toBe(409);
  });

  it("lets a rejected name be suggested again", async () => {
    const { id } = await suggest("Velka Druin");
    expect((await decide("reject", id)).status).toBe(204);
    expect((await suggest("Velka Druin")).status).toBe(201);
  });

  it("can't see or decide another university's suggestions", async () => {
    const { id } = await suggest("Velka Druin");
    expect((await list(betaAdmin)).page.items).toEqual([]);
    expect((await decide("approve", id, betaAdmin)).status).toBe(404);
    expect((await decide("reject", id, betaAdmin)).status).toBe(404);
  });
});

it("deletes suggestions with the account but keeps approved faculty", async () => {
  const leaver = user("leaver");
  await call(leaver, "put", "/v2/me");
  await suggest("Velka Druin", leaver);
  const { id } = await suggest("Orma Teskil", leaver);
  await decide("approve", id);

  expect((await call(leaver, "delete", "/v2/me")).status).toBe(204);
  expect(await db.select().from(facultySuggestions)).toEqual([]);
  expect((await db.select().from(faculty)).map((f) => f.name)).toContain(
    "Orma Teskil",
  );
});

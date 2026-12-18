import {
  applyD1Migrations,
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { universities, universityDomains } from "../src/db/schema";
import app from "../src/index";

const db = createDb(env.DB);
const base = "https://directory.test/v2/universities";

type UniversityPage = {
  items: {
    slug: string;
    domains: string[];
    status: string;
    name: string;
    providers: string[];
  }[];
  nextCursor: string | null;
};

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await db.insert(universities).values([
    {
      id: "demo-alpha",
      slug: "alpha",
      name: "Alpha University",
      shortName: "Alpha",
      providers: ["google"],
    },
    {
      id: "demo-hidden",
      slug: "hidden",
      name: "Hidden University",
      shortName: "Hidden",
      providers: ["google"],
      status: "inactive",
    },
    {
      id: "demo-zeta",
      slug: "zeta",
      name: "Zeta University",
      shortName: "Zeta",
      providers: ["microsoft"],
    },
  ]);
  await db.insert(universityDomains).values([
    { universityId: "demo-alpha", domain: "alpha.example" },
    { universityId: "demo-alpha", domain: "alpha-two.example" },
  ]);
});

describe("public university directory", () => {
  it("serves the OpenAPI page shape without authentication and contains the KIIT seed", async () => {
    const res = await exports.default.fetch(base);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(res.headers.get("X-Request-Id")).toMatch(/^[a-f0-9-]{36}$/);
    const result = await res.json<UniversityPage>();
    expect(result.items.map((item) => item.slug)).toEqual([
      "alpha",
      "kiit",
      "zeta",
    ]);
    expect(result.items[1]).toEqual({
      slug: "kiit",
      name: "KIIT University",
      shortName: "KIIT",
      logoUrl: null,
      domains: ["kiit.ac.in"],
      providers: ["google"],
      status: "active",
    });
    expect(result.items[0].domains).toEqual([
      "alpha-two.example",
      "alpha.example",
    ]);
    expect(result.nextCursor).toBeNull();
  });

  it("follows opaque cursors without duplicates and ends with null", async () => {
    const first = await (
      await exports.default.fetch(`${base}?limit=1`)
    ).json<UniversityPage>();
    expect(first.items.map((item) => item.slug)).toEqual(["alpha"]);
    expect(first.nextCursor).toBeTruthy();
    const second = await (
      await exports.default.fetch(`${base}?limit=1&cursor=${first.nextCursor}`)
    ).json<UniversityPage>();
    expect(second.items.map((item) => item.slug)).toEqual(["kiit"]);
    expect(second.nextCursor).toBeTruthy();
    const last = await (
      await exports.default.fetch(`${base}?limit=1&cursor=${second.nextCursor}`)
    ).json<UniversityPage>();
    expect(last.items.map((item) => item.slug)).toEqual(["zeta"]);
    expect(last.nextCursor).toBeNull();
  });

  it.each([
    "limit=0",
    "limit=51",
    "limit=1.5",
    "limit=1&limit=2",
    "cursor=!!!",
    "cursor=a",
  ])("returns the v2 validation envelope for %s", async (query) => {
    const id = "4b94176a-966d-4eb7-8085-d60df1eb7eb3";
    const res = await exports.default.fetch(`${base}?${query}`, {
      headers: { "X-Request-Id": id },
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Request-Id")).toBe(id);
    expect(await res.json()).toMatchObject({
      error: {
        code: "VALIDATION_FAILED",
        requestId: id,
        fields: expect.any(Object),
      },
    });
  });

  it("reuses cached public data without replaying another request's ID", async () => {
    const url = `${base}?limit=50`;
    const firstId = "4b94176a-966d-4eb7-8085-d60df1eb7eb3";
    const secondId = "4b94176a-966d-4eb7-8085-d60df1eb7eb4";
    const ctx = createExecutionContext();
    const first = await app.fetch(
      new Request(url, { headers: { "X-Request-Id": firstId } }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Request-Id")).toBe(firstId);
    const original = await first.json<UniversityPage>();
    await db
      .update(universities)
      .set({ name: "Changed name" })
      .where(eq(universities.id, "demo-alpha"));
    const second = await exports.default.fetch(url, {
      headers: { "X-Request-Id": secondId },
    });
    expect(second.status).toBe(200);
    expect(second.headers.get("X-Request-Id")).toBe(secondId);
    expect(await second.json<UniversityPage>()).toEqual(original);
  });
});

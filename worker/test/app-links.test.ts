import { beforeAll, describe, expect, it } from "vitest";
import { envFromProcess } from "../src/config";
import { createDb } from "../src/db/client";
import { faculty, reviews, universities, users } from "../src/db/schema";
import app from "../src/index";
import { applyTestMigrations, env } from "./env";

const db = createDb(env.DB);
const TEST_CERT = Array(32).fill("0A").join(":");
const get = (path: string, vars: Record<string, string> = {}) =>
  app.fetch(new Request(`https://kritique.test${path}`), {
    ...env,
    ...envFromProcess(env.DB, vars),
    RATE_LIMITS: env.RATE_LIMITS,
  });

beforeAll(async () => {
  await applyTestMigrations();
  await db.insert(universities).values({
    id: "closed",
    slug: "closed",
    name: "Closed University",
    shortName: "Closed",
    providers: ["google"],
    status: "inactive",
  });
  const row = { universityId: "kiit", name: "Asha Rao" };
  await db.insert(faculty).values([
    { ...row, id: "f-1", avgRating: 4.25, totalRatings: 2 },
    { ...row, id: "f-one", avgRating: 3, totalRatings: 1 },
    { ...row, id: "f-new" },
    { ...row, id: "f-html", name: `<script>alert("x")</script>` },
    { ...row, id: "f-closed", universityId: "closed" },
  ]);
  await db.insert(users).values({
    id: "u-1",
    universityId: "kiit",
    firebaseUid: "uid-1",
    name: "Real Name",
    anonName: "Quiet Finch",
  });
  await db.insert(reviews).values({
    id: "r-1",
    universityId: "kiit",
    userId: "u-1",
    facultyId: "f-1",
    rating: 4,
    feedback: "private words",
    status: "published",
  });
});

describe("assetlinks.json", () => {
  it("lets the Play Store app open links", async () => {
    const res = await get("/.well-known/assetlinks.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    const [statement] = (await res.json()) as {
      relation: string[];
      target: Record<string, unknown> & { sha256_cert_fingerprints: string[] };
    }[];
    expect(statement.relation).toEqual([
      "delegate_permission/common.handle_all_urls",
    ]);
    expect(statement.target).toMatchObject({
      namespace: "android_app",
      package_name: "in.iot.lab.kritique",
    });
    const certs = statement.target.sha256_cert_fingerprints;
    expect(certs).toHaveLength(1);
    expect(certs[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it("adds test certificates only when they are set", async () => {
    const res = await get("/.well-known/assetlinks.json", {
      ANDROID_TEST_CERT_SHA256: ` ${TEST_CERT.toLowerCase()}, ${TEST_CERT}`,
    });
    const [{ target }] = (await res.json()) as {
      target: { sha256_cert_fingerprints: string[] };
    }[];
    expect(target.sha256_cert_fingerprints.slice(1)).toEqual([
      TEST_CERT,
      TEST_CERT,
    ]);
  });
});

describe("apple-app-site-association", () => {
  const path = "/.well-known/apple-app-site-association";

  it("doesn't exist until the iOS app does", async () => {
    expect((await get(path)).status).toBe(404);
  });

  it("covers shared links only", async () => {
    const res = await get(path, { APPLE_APP_ID: "ABCDE12345.in.iot.app" });
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({
      applinks: {
        details: [
          { appIDs: ["ABCDE12345.in.iot.app"], components: [{ "/": "/f/*" }] },
        ],
      },
    });
  });
});

describe("settings", () => {
  it.each([
    { ANDROID_TEST_CERT_SHA256: "AB:CD" },
    { ANDROID_TEST_CERT_SHA256: `${TEST_CERT},` },
    { APPLE_APP_ID: "in.iot.app" },
  ])("refuses %o", (vars) => {
    expect(() => envFromProcess(env.DB, vars)).toThrow(Object.keys(vars)[0]);
  });
});

describe("shared teacher page", () => {
  const text = async (path: string) => {
    const res = await get(path);
    return { res, body: await res.text() };
  };

  it("shows the name, rating and store link without signing in", async () => {
    const { res, body } = await text("/f/f-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(res.headers.get("Content-Security-Policy")).toContain(
      "default-src 'none'",
    );
    expect(body).toContain("<h1>Asha Rao</h1>");
    expect(body).toMatch(/4\.[23] out of 5 from 2 reviews/);
    expect(body).toContain(
      "https://play.google.com/store/apps/details?id=in.iot.lab.kritique",
    );
    expect(body).not.toMatch(/private words|Finch|Real Name/);
  });

  it("words one review and none correctly", async () => {
    expect((await text("/f/f-one")).body).toContain("from 1 review<");
    expect((await text("/f/f-new")).body).toContain("No reviews yet");
  });

  it("escapes names", async () => {
    const { body } = await text("/f/f-html");
    expect(body).not.toContain("<script");
    expect(body).toContain("&lt;script&gt;");
  });

  it.each(["/f/nobody", "/f/f-closed", "/f/%27%20or%201=1"])(
    "answers 404 with a page for %s",
    async (path) => {
      const { res, body } = await text(path);
      expect(res.status).toBe(404);
      expect(body).toContain("Teacher not found");
      expect(body).toContain("play.google.com");
    },
  );
});
